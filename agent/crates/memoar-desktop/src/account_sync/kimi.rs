//! Kimi (www.kimi.com).
//!
//! Not yet checked against a real account: every endpoint below is taken from
//! open-source exporters, cited next to it.
//!
//! The site speaks Connect RPC with JSON: every call is a POST to
//! `/apiv2/<service>/<Method>`, camelCase keys, int64 values as strings and
//! RFC 3339 times. The page keeps its token in `localStorage.access_token`
//! and sends it as a bearer header.
//! Sources: micooz/kimi-chat-exporter `lib/api.js` (`SERVICES`,
//! `BASE_HEADERS`, `KimiApi.rpc`, `listChatsBody`, `listAllChats`),
//! `lib/job-engine.js` (`loadMessages`, `refreshUrl`), xiaoY233/Chat2API
//! `src/main/proxy/adapters/kimi.ts`.
//!
//! The messages of one chat come in pages. The stored conversation is every
//! page's `messages` joined into one `{"chatId", "messages"}` object, the
//! messages themselves as the site sent them.

use serde_json::{Value, json};

use super::service::{
    Account, Method, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, send_json,
    stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "kimi",
    name: "Kimi",
    source: "kimi-web",
    file_source: "kimi-web-file",
    home: "https://www.kimi.com/robots.txt",
    // The start page, which offers sign-in to a signed-out visitor.
    sign_in: "https://www.kimi.com/",
    verified: false,
};

const BASE: &str = "https://www.kimi.com/apiv2";
const LIST_CHATS: &str = "kimi.chat.v1.ChatService/ListChats";
const LIST_MESSAGES: &str = "kimi.gateway.chat.v1.ChatService/ListMessages";
const PAGE: usize = 100;
const MESSAGE_PAGE: usize = 200;
/// Message pages read for one chat before it is called too long to read.
const MESSAGE_PAGES: usize = 25;

#[path = "kimi_files.rs"]
mod files;

/// The token and the headers micooz `BASE_HEADERS` sends.
const HEADERS: &str = r#"
const token = localStorage.getItem("access_token");
if (!token) return null;
return {
  Authorization: "Bearer " + token,
  "connect-protocol-version": "1",
  "x-msh-platform": "web",
};
"#;

pub struct Kimi;

/// One Connect RPC call.
pub(super) fn rpc(method: &str, body: &Value) -> Request {
    Request {
        url: format!("{BASE}/{method}"),
        method: Method::Post {
            body: body.to_string(),
            content_type: "application/json",
        },
        headers: Some(HEADERS),
        form: None,
        binary: false,
        anonymous: false,
    }
}

// ListChats {pageSize, query, includePinned, pageToken}: micooz `lib/api.js`
// `listChatsBody`.
fn list_body(size: usize, token: Option<&str>) -> Value {
    let mut body = json!({"pageSize": size, "query": "", "includePinned": true});
    if let Some(token) = token {
        body["pageToken"] = json!(token);
    }
    body
}

/// A chat's last change: `updateTime`, else `createTime`, as RFC 3339 text.
fn updated(chat: &Value) -> Option<String> {
    stamp(chat.get("updateTime")).or_else(|| stamp(chat.get("createTime")))
}

/// One page, newest change first, pinned chats among the rest by date.
fn page_of(body: &Value, first: bool) -> Result<Page, SyncError> {
    let chats = body
        .get("chats")
        .and_then(Value::as_array)
        .ok_or_else(|| SyncError::Shape("the chat list has no `chats`".to_owned()))?;
    let pinned = body.get("pinnedChats").and_then(Value::as_array);
    let mut items: Vec<Summary> = Vec::new();
    for chat in chats
        .iter()
        .chain(pinned.into_iter().flatten().filter(|_| first))
    {
        let id = text_field(chat, "id", "a listed chat")?;
        if items.iter().any(|known| known.id == id) {
            continue;
        }
        items.push(Summary {
            created: stamp(chat.get("createTime")),
            id: id.to_owned(),
            updated: updated(chat)
                .ok_or_else(|| SyncError::Shape("a listed chat has no `updateTime`".to_owned()))?,
            title: None,
        });
    }
    // RFC 3339 times in UTC sort as text.
    items.sort_by(|a, b| b.updated.cmp(&a.updated));
    let next = body
        .get("nextPageToken")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty() && !chats.is_empty())
        .map(str::to_owned);
    Ok(Page { items, next })
}

// ListMessages {chatId, pageSize, direction, pageToken}: micooz
// `lib/job-engine.js` `loadMessages`.
fn messages_body(chat: &str, token: Option<&str>) -> Value {
    let mut body =
        json!({"chatId": chat, "pageSize": MESSAGE_PAGE, "direction": "DIRECTION_FORWARD"});
    if let Some(token) = token {
        body["pageToken"] = json!(token);
    }
    body
}

impl Service for Kimi {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn files(&self) -> Option<&dyn crate::account_sync::files::Files> {
        Some(&files::KimiFiles)
    }

    /// The smallest page of the list: micooz checks no more than the token.
    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let body = send_json(transport, &rpc(LIST_CHATS, &list_body(10, None)))?;
        page_of(&body, true)?;
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let body = send_json(transport, &rpc(LIST_CHATS, &list_body(PAGE, cursor)))?;
        page_of(&body, cursor.is_none())
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let mut messages: Vec<Value> = Vec::new();
        let mut token: Option<String> = None;
        for _ in 0..MESSAGE_PAGES {
            let body = send_json(
                transport,
                &rpc(LIST_MESSAGES, &messages_body(&summary.id, token.as_deref())),
            )?;
            let Some(Value::Array(page)) = body.get("messages").cloned() else {
                return Err(SyncError::Shape("a chat has no `messages`".to_owned()));
            };
            let empty = page.is_empty();
            messages.extend(page);
            token = body
                .get("nextPageToken")
                .and_then(Value::as_str)
                .filter(|next| !next.is_empty() && !empty)
                .map(str::to_owned);
            if token.is_none() {
                let stored = json!({"chatId": summary.id, "messages": messages});
                return Ok(stored.to_string().into_bytes());
            }
        }
        Err(SyncError::Shape(format!(
            "a chat has more than {} messages",
            MESSAGE_PAGE * MESSAGE_PAGES
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn posts_connect_json_with_the_page_token() {
        let request = rpc(LIST_CHATS, &list_body(100, Some("t2")));
        assert_eq!(
            request.url,
            "https://www.kimi.com/apiv2/kimi.chat.v1.ChatService/ListChats"
        );
        let Method::Post { body, content_type } = &request.method else {
            panic!("ListChats is a POST");
        };
        assert_eq!(content_type, &"application/json");
        let sent: Value = serde_json::from_str(body).unwrap();
        assert_eq!(sent["pageToken"], "t2");
        assert_eq!(sent["includePinned"], true);
        assert!(list_body(1, None).get("pageToken").is_none());
        assert!(HEADERS.contains("localStorage.getItem(\"access_token\")"));
    }

    #[test]
    fn lists_pinned_chats_once_and_newest_first() {
        let body = json!({
            "chats": [
                {"id": "b", "updateTime": "2026-11-02T09:20:41Z", "createTime": "2026-11-02T09:14:03Z"},
                {"id": "c", "createTime": "2026-10-01T00:00:00Z"}
            ],
            "pinnedChats": [
                {"id": "p", "updateTime": "2026-12-01T00:00:00Z"},
                {"id": "b", "updateTime": "2026-11-02T09:20:41Z"}
            ],
            "nextPageToken": "next"
        });
        let page = page_of(&body, true).unwrap();
        let ids: Vec<_> = page.items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["p", "b", "c"]);
        assert_eq!(page.items[2].updated, "2026-10-01T00:00:00Z");
        assert_eq!(page.next.as_deref(), Some("next"));
        assert_eq!(page_of(&body, false).unwrap().items.len(), 2);
        let last = json!({"chats": [], "nextPageToken": ""});
        assert_eq!(page_of(&last, false).unwrap().next, None);
        assert!(page_of(&json!({}), true).is_err());
    }
}
