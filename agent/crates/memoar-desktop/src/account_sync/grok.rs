//! Grok (grok.com).
//!
//! The site's own UI reads the session from `/api/auth/session`, lists
//! conversations from `/rest/app-chat/conversations` paged by
//! `nextPageToken`, and opens one in two steps: the tree of response ids from
//! `response-node`, then the responses themselves by POSTing those ids to
//! `load-responses`. The session cookie is all the read endpoints need.
//! Sources, all read 2026-12:
//!
//! - `/api/auth/session`: jackwener/OpenCLI `clis/grok/history-api.js`
//!   (`requireGrokUserId`).
//! - The list: jackwener/OpenCLI `clis/grok/history-api.js`
//!   (`listConversations`), mvanhorn/agent-tincan `extension/ops.js`,
//!   kenn-io/agentsview `internal/importer/grok_web_sync.go`.
//! - `response-node` and `load-responses`: jackwener/OpenCLI
//!   `clis/grok/history-api.js` (`loadConversation`), Laumss/loominary
//!   `src/grok.js` (`getConversation`), egroup-labs/kept
//!   `extension/platforms/grok.js`.
//! - The conversation's own record, `/rest/app-chat/conversations/<id>`:
//!   egroup-labs/kept `extension/platforms/grok.js`
//!   (`fetchGrokConversationMeta`), deeplook/grokko
//!   `src/grokko/conversations.py` (`get_conversation_by_id`).
//!
//! What is stored is one object: `conversation` (that record, or null when it
//! did not answer), `responseNodes` and `responses`, each as the site sent it.

use serde_json::{Value, json};

use super::service::{
    Account, Method, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked,
    encode, send_json, stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "grok",
    name: "Grok",
    source: "grok-web",
    file_source: "grok-web-file",
    // UNVERIFIED: that grok.com serves a robots.txt. Any page on the origin
    // works for the requests.
    home: "https://grok.com/robots.txt",
    sign_in: "https://grok.com/",
    verified: false,
};

const ORIGIN: &str = "https://grok.com";
const BASE: &str = "https://grok.com/rest/app-chat/conversations";
/// OpenCLI and kept list 60 at a time.
const PAGE: usize = 60;

#[path = "grok_files.rs"]
mod files;

pub struct Grok;

fn list_url(cursor: Option<&str>) -> String {
    match cursor {
        Some(token) => format!("{BASE}?pageSize={PAGE}&pageToken={}", encode(token)),
        None => format!("{BASE}?pageSize={PAGE}"),
    }
}

/// The signed-in user's id, in the current or the older next-auth shape.
fn user_id(session: &Value) -> Option<&str> {
    session
        .pointer("/session/userId")
        .or_else(|| session.pointer("/user/id"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

/// The response ids of a `response-node` answer, in the order sent.
fn response_ids(nodes: &Value) -> Result<Vec<String>, SyncError> {
    let list = nodes
        .get("responseNodes")
        .and_then(Value::as_array)
        .ok_or_else(|| SyncError::Shape("a conversation has no `responseNodes`".to_owned()))?;
    list.iter()
        .map(|node| text_field(node, "responseId", "a response node").map(str::to_owned))
        .collect()
}

impl Service for Grok {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn files(&self) -> Option<&dyn crate::account_sync::files::Files> {
        Some(&files::GrokFiles)
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let response = transport.send(&Request::get(format!("{ORIGIN}/api/auth/session")))?;
        // agentsview reads 401 and 403 from grok.com as signed out.
        if matches!(response.status, 401 | 403) {
            return Err(SyncError::SignedOut);
        }
        let response = checked(response)?;
        let session: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("the session was not JSON".to_owned()))?;
        // grok.com lets a visitor chat signed out: only a user id counts.
        match user_id(&session) {
            Some(_) => Ok(Account::default()),
            None => Err(SyncError::SignedOut),
        }
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let body = send_json(transport, &Request::get(list_url(cursor)))?;
        let items = body
            .get("conversations")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                SyncError::Shape("the conversation list has no `conversations`".to_owned())
            })?;
        let mut page = Page::default();
        for item in items {
            let id = text_field(item, "conversationId", "a listed conversation")?;
            let updated = stamp(item.get("modifyTime"))
                .or_else(|| stamp(item.get("createTime")))
                .ok_or_else(|| {
                    SyncError::Shape("a listed conversation has no `modifyTime`".to_owned())
                })?;
            page.items.push(Summary {
                created: stamp(item.get("createTime")),
                id: id.to_owned(),
                updated,
                title: None,
            });
        }
        // OpenCLI also stops on a token that repeats.
        page.next = body
            .get("nextPageToken")
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty() && Some(*token) != cursor && !items.is_empty())
            .map(str::to_owned);
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let at = format!("{BASE}/{}", encode(&summary.id));
        let nodes = send_json(
            transport,
            &Request::get(format!("{at}/response-node?includeThreads=true")),
        )?;
        let ids = response_ids(&nodes)?;
        let loaded = send_json(
            transport,
            &Request {
                url: format!("{at}/load-responses"),
                method: Method::Post {
                    body: json!({ "responseIds": ids }).to_string(),
                    content_type: "application/json",
                },
                headers: None,
                form: None,
                binary: false,
                anonymous: false,
            },
        )?;
        let responses = loaded
            .get("responses")
            .filter(|value| value.is_array())
            .cloned()
            .ok_or_else(|| SyncError::Shape("a conversation has no `responses`".to_owned()))?;
        // The title and times. A conversation that reads without them is
        // still worth keeping, so a refusal here leaves `conversation` null.
        let conversation = send_json(transport, &Request::get(at)).unwrap_or(Value::Null);
        let stored = json!({
            "conversation": conversation,
            "responseNodes": nodes.get("responseNodes").cloned().unwrap_or(Value::Null),
            "responses": responses,
        });
        Ok(stored.to_string().into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_user_from_either_session_shape() {
        assert_eq!(
            user_id(&json!({"status": "authenticated", "session": {"userId": "u"}})),
            Some("u")
        );
        assert_eq!(user_id(&json!({"user": {"id": "v"}})), Some("v"));
        assert_eq!(user_id(&json!({"session": {"userId": ""}})), None);
        assert_eq!(user_id(&json!({})), None);
    }

    #[test]
    fn pages_by_token() {
        assert_eq!(list_url(None), format!("{BASE}?pageSize=60"));
        assert_eq!(
            list_url(Some("a b")),
            format!("{BASE}?pageSize=60&pageToken=a%20b")
        );
    }

    #[test]
    fn names_a_node_without_an_id() {
        let ok = json!({"responseNodes": [{"responseId": "a"}, {"responseId": "b"}]});
        assert_eq!(response_ids(&ok).unwrap(), ["a", "b"]);
        assert!(response_ids(&json!({"responseNodes": [{}]})).is_err());
        assert!(response_ids(&json!({"nodes": []})).is_err());
    }
}
