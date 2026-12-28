//! Qwen Chat (chat.qwen.ai).
//!
//! Not yet checked against a real account: every endpoint below is taken from
//! open-source exporters, cited next to it.
//!
//! The site keeps a short-lived token in `localStorage` and sends it as a
//! bearer header. Without it the API treats a signed-in page as a guest.
//! Every answer is `{success, data}`, and a refusal is HTTP 200 with
//! `success: false` and `data.code`.
//! Sources: nikolaylosev/ai-chat-exporter `docs/platforms-qwen.md`,
//! `src/adapters/qwen/adapter.ts` (`get()`, `AUTH_CODES`) and
//! `src/content/qwen.ts` (`pageToken()`), urzeye/ophel
//! `src/adapters/qwen-studio.ts` (`getQwenAccessToken`,
//! `fetchQwenChatHistoryPages`), get2work/qwen-proxy `docs/SPEC.md`.
//!
//! Chats inside a project are listed per project and are not read yet.

use serde_json::Value;

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked, encode,
    send_json, stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "qwen",
    name: "Qwen",
    source: "qwen-web",
    file_source: "qwen-web-file",
    home: "https://chat.qwen.ai/robots.txt",
    // The start page, which offers sign-in to a signed-out visitor.
    sign_in: "https://chat.qwen.ai/",
    verified: false,
};

const BASE: &str = "https://chat.qwen.ai/api/v2";

#[path = "qwen_files.rs"]
mod files;

/// The token as current builds keep it (`qwen_access_token_state`, JSON with
/// `token`) or older ones (`token`, plain or a JSON string). It lives about
/// fifteen minutes and the site refreshes it, so it is read again for every
/// request (ai-chat-exporter `src/content/qwen.ts` `pageToken()`).
const HEADERS: &str = r#"
function read(key) {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed.token === "string") return parsed.token;
    return null;
  } catch (error) {
    return raw;
  }
}
const token = read("qwen_access_token_state") || read("token");
if (!token) return null;
return { Authorization: "Bearer " + token, source: "web" };
"#;

pub struct Qwen;

fn request(url: String) -> Request {
    Request::get(url).with_headers(HEADERS)
}

/// `data` of an answer, or what a refusal says.
fn data(body: &Value) -> Result<&Value, SyncError> {
    if body.get("success").and_then(Value::as_bool) == Some(true) {
        return body
            .get("data")
            .ok_or_else(|| SyncError::Shape("the answer has no `data`".to_owned()));
    }
    let code = body
        .pointer("/data/code")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    // ai-chat-exporter `src/adapters/qwen/adapter.ts` `AUTH_CODES`.
    if matches!(
        code.as_str(),
        "unauthorized" | "invalid token" | "forbidden"
    ) {
        return Err(SyncError::SignedOut);
    }
    if code.is_empty() {
        Err(SyncError::Shape("the answer has no `success`".to_owned()))
    } else {
        Err(SyncError::Shape(format!("Qwen answered {code}")))
    }
}

// GET /api/v2/chats/?page=N&exclude_project=true, N from 1, an empty `data`
// ending it. ai-chat-exporter `docs/platforms-qwen.md` section 2 and
// `src/adapters/qwen/adapter.ts` list loop.
fn list_url(page: usize) -> String {
    format!("{BASE}/chats/?page={page}&exclude_project=true")
}

fn summaries(items: &[Value]) -> Result<Vec<Summary>, SyncError> {
    items
        .iter()
        .map(|item| {
            let id = text_field(item, "id", "a listed chat")?;
            let updated = stamp(item.get("updated_at"))
                .or_else(|| stamp(item.get("created_at")))
                .ok_or_else(|| SyncError::Shape("a listed chat has no `updated_at`".to_owned()))?;
            Ok(Summary {
                created: stamp(item.get("created_at")),
                id: id.to_owned(),
                updated,
                title: None,
            })
        })
        .collect()
}

fn listed(data: &Value) -> Result<&Vec<Value>, SyncError> {
    data.as_array()
        .ok_or_else(|| SyncError::Shape("the chat list is not a list".to_owned()))
}

/// Newest change first, by the epoch seconds the list sends.
fn newest_first(items: &mut [Summary]) {
    let when = |summary: &Summary| summary.updated.parse::<f64>().unwrap_or(0.0);
    items.sort_by(|a, b| when(b).total_cmp(&when(a)));
}

impl Service for Qwen {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn files(&self) -> Option<&dyn crate::account_sync::files::Files> {
        Some(&files::QwenFiles)
    }

    /// The first page of the list, as ai-chat-exporter checks a session.
    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let body = send_json(transport, &request(list_url(1)))?;
        listed(data(&body)?)?;
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let number: usize = cursor.and_then(|at| at.parse().ok()).unwrap_or(1);
        let body = send_json(transport, &request(list_url(number)))?;
        let items = listed(data(&body)?)?;
        let mut page = Page {
            items: summaries(items)?,
            next: (!items.is_empty()).then(|| (number + 1).to_string()),
        };
        if cursor.is_none() {
            // UNVERIFIED: whether the main list holds pinned chats. They have
            // an endpoint of their own, GET /api/v2/chats/pinned
            // (ai-chat-exporter `docs/platforms-qwen.md` section 2), read with
            // the first page and put in their place by date.
            let pinned = send_json(transport, &request(format!("{BASE}/chats/pinned")))?;
            if let Ok(items) = data(&pinned).and_then(listed) {
                page.items.extend(summaries(items)?);
            }
            newest_first(&mut page.items);
        }
        Ok(page)
    }

    // GET /api/v2/chats/<id>: without `limit` the whole tree in one answer.
    // ai-chat-exporter `docs/platforms-qwen.md` sections 2 and 3, ophel
    // `src/adapters/qwen-studio.ts` `fetchConversationPage`.
    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let url = format!("{BASE}/chats/{}", encode(&summary.id));
        let response = checked(transport.send(&request(url))?)?;
        let body: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("a chat was not JSON".to_owned()))?;
        if !data(&body)?
            .pointer("/chat/history/messages")
            .is_some_and(Value::is_object)
        {
            return Err(SyncError::Shape(
                "a chat has no `chat.history.messages`".to_owned(),
            ));
        }
        Ok(response.body.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_envelope_and_its_refusals() {
        assert_eq!(
            data(&json!({"success": true, "data": []})).unwrap(),
            &json!([])
        );
        let refused = |code: &str| json!({"success": false, "data": {"code": code}});
        assert_eq!(data(&refused("Unauthorized")), Err(SyncError::SignedOut));
        assert_eq!(data(&refused("invalid token")), Err(SyncError::SignedOut));
        assert!(matches!(
            data(&refused("Not_Found")),
            Err(SyncError::Shape(_))
        ));
        assert!(matches!(data(&json!({})), Err(SyncError::Shape(_))));
    }

    #[test]
    fn reads_list_items_and_orders_them_newest_first() {
        let items = json!([
            {"id": "a", "updated_at": 1_752_312_420, "created_at": 1_752_312_413},
            {"id": "b", "created_at": 1_752_312_999}
        ]);
        let mut found = summaries(items.as_array().unwrap()).unwrap();
        assert_eq!(found[0].updated, "1752312420");
        assert_eq!(found[0].created.as_deref(), Some("1752312413"));
        assert_eq!(found[1].updated, "1752312999");
        newest_first(&mut found);
        assert_eq!(found[0].id, "b");
        assert!(summaries(&[json!({"title": "x"})]).is_err());
        assert_eq!(
            list_url(2),
            format!("{BASE}/chats/?page=2&exclude_project=true")
        );
    }

    #[test]
    fn the_token_is_read_in_the_page_for_every_request() {
        assert!(HEADERS.contains("read(\"qwen_access_token_state\") || read(\"token\")"));
        assert!(HEADERS.contains("if (!token) return null;"));
    }
}
