//! Mistral Le Chat (chat.mistral.ai).
//!
//! The site's own UI talks tRPC with the superjson transformer, batched over
//! GET: `/api/trpc/<proc>[,<proc>]?batch=1&input=<json>`, where the input maps
//! each position to `{"json": <input>}` and the answer is a list of
//! `{"result":{"data":{"json": <payload>}}}`, one per procedure. The session
//! cookie is all it needs. Sources, all read 2026-12:
//!
//! - `user.session`: vkop007/mikacli `src/platforms/llm/mistral/service.ts`
//!   (`fetchMistralUserSession`), lordmacu/mistral-proxy `api/routes/users.py`.
//! - `chat.last`, paged by `nextCursor`: UnOrdinary95/Mistral-UserScript
//!   `mistral-bulk-chat-manager.user.js` (`fetchChats`),
//!   breakwater2026/TotalRecalls `totalrecalls/adapters/mistral/adapter.py`
//!   (`list_conversations`), lordmacu/mistral-proxy
//!   `api/routes/conversations.py` (`list_conversations`).
//! - `chat.byId,message.all` in one batch: L-a-r-t/chatgpt-to-notion
//!   `src/models/mistral/api/getConversation.ts`, XBotzLauncher/scrape
//!   `lib/mistral.js` (`getChatMessages`).
//!
//! Message files are not fetched: no source reads the shape of `files`.

use serde_json::{Value, json};

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked, encode,
    stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "lechat",
    name: "Le Chat",
    source: "lechat-web",
    file_source: "lechat-web-file",
    // UNVERIFIED: that chat.mistral.ai serves a robots.txt. Any page on the
    // origin works for the requests.
    home: "https://chat.mistral.ai/robots.txt",
    sign_in: "https://chat.mistral.ai/chat",
    verified: false,
};

const TRPC: &str = "https://chat.mistral.ai/api/trpc";
/// The most message pages one conversation is read in.
const MAX_PAGES: usize = 50;

/// The header the site's own tRPC client sends. mikacli, the userscript and
/// scrape send it too. TotalRecalls reports the endpoints answer without it.
const HEADERS: &str = r#"return { "x-trpc-source": "nextjs-react" };"#;

pub struct Lechat;

/// A batched tRPC GET for `procs`, one input each.
fn batch(procs: &[&str], inputs: &[Value]) -> Request {
    let mut map = serde_json::Map::new();
    for (at, input) in inputs.iter().enumerate() {
        map.insert(at.to_string(), input.clone());
    }
    let url = format!(
        "{TRPC}/{}?batch=1&input={}",
        procs.join(","),
        encode(&Value::Object(map).to_string())
    );
    Request::get(url).with_headers(HEADERS)
}

/// The list's input. The cursor goes back as the superjson Date the list
/// sends it as, the way the userscript (which runs in the page) sends it.
/// UNVERIFIED: whether `chat.last` with no filter includes project chats.
fn list_input(cursor: Option<&str>) -> Value {
    match cursor {
        None => json!({"json": {}}),
        Some(at) => json!({
            "json": {"cursor": at},
            "meta": {"values": {"cursor": ["Date"]}, "v": 1}
        }),
    }
}

/// The payload of one batch position, or why there is none.
fn payload<'a>(body: &'a Value, at: usize, what: &str) -> Result<&'a Value, SyncError> {
    let entry = body
        .as_array()
        .and_then(|all| all.get(at))
        .ok_or_else(|| SyncError::Shape(format!("{what} is not a tRPC batch")))?;
    if let Some(error) = entry.get("error") {
        let status = error
            .pointer("/json/data/httpStatus")
            .and_then(Value::as_u64);
        let code = error.pointer("/json/data/code").and_then(Value::as_str);
        if status == Some(401) || code == Some("UNAUTHORIZED") {
            return Err(SyncError::SignedOut);
        }
        return Err(SyncError::Shape(format!("{what} answered a tRPC error")));
    }
    entry
        .pointer("/result/data/json")
        .ok_or_else(|| SyncError::Shape(format!("{what} has no `result.data.json`")))
}

fn send_batch(
    transport: &mut dyn Transport,
    request: &Request,
    what: &str,
) -> Result<(Value, String), SyncError> {
    let response = checked(transport.send(request)?)?;
    let body = serde_json::from_str(&response.body)
        .map_err(|_| SyncError::Shape(format!("{what} was not JSON")))?;
    Ok((body, response.body))
}

/// A cursor to read on with, when the payload names one.
fn next_cursor(payload: &Value) -> Option<Value> {
    payload
        .get("nextCursor")
        .filter(|cursor| !cursor.is_null())
        .cloned()
}

impl Service for Lechat {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let request = batch(&["user.session"], &[json!({"json": {}})]);
        let (body, _) = send_batch(transport, &request, "the session")?;
        let session = payload(&body, 0, "the session")?;
        // An anonymous visitor has a session too, with no user in it.
        if session.pointer("/user/id").is_none_or(Value::is_null) {
            return Err(SyncError::SignedOut);
        }
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let request = batch(&["chat.last"], &[list_input(cursor)]);
        let (body, _) = send_batch(transport, &request, "the chat list")?;
        let list = payload(&body, 0, "the chat list")?;
        let items = list
            .get("items")
            .and_then(Value::as_array)
            .ok_or_else(|| SyncError::Shape("the chat list has no `items`".to_owned()))?;
        let mut page = Page::default();
        for item in items {
            let id = text_field(item, "id", "a listed chat")?;
            let updated = stamp(item.get("updatedAt"))
                .or_else(|| stamp(item.get("createdAt")))
                .ok_or_else(|| SyncError::Shape("a listed chat has no `updatedAt`".to_owned()))?;
            page.items.push(Summary {
                created: stamp(item.get("createdAt")),
                id: id.to_owned(),
                updated,
                title: None,
            });
        }
        page.next = if items.is_empty() {
            None
        } else {
            list.get("nextCursor").and_then(|at| stamp(Some(at)))
        };
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let id = summary.id.as_str();
        let request = batch(
            &["chat.byId", "message.all"],
            &[json!({"json": {"id": id}}), json!({"json": {"chatId": id}})],
        );
        let (first, raw) = send_batch(transport, &request, "a chat")?;
        payload(&first, 0, "a chat")?;
        let messages = payload(&first, 1, "a chat's messages")?;
        if !messages.get("items").is_some_and(Value::is_array) {
            return Err(SyncError::Shape(
                "a chat's messages have no `items`".to_owned(),
            ));
        }
        let Some(mut cursor) = next_cursor(messages) else {
            // The common case: the batch exactly as the site answered it.
            return Ok(raw.into_bytes());
        };
        // A long chat: each further page's entry is appended to the batch.
        // UNVERIFIED: paging `message.all` by `cursor` is read by
        // lordmacu/mistral-proxy `api/routes/conversations.py` (`get_messages`) alone.
        let mut entries = first.as_array().cloned().unwrap_or_default();
        for _ in 1..MAX_PAGES {
            let input = json!({"json": {"chatId": id, "cursor": cursor}});
            let request = batch(&["message.all"], &[input]);
            let (body, _) = send_batch(transport, &request, "a chat's messages")?;
            let next = next_cursor(payload(&body, 0, "a chat's messages")?);
            entries.extend(body.as_array().into_iter().flatten().take(1).cloned());
            match next {
                Some(at) if at != cursor => cursor = at,
                _ => break,
            }
        }
        Ok(Value::Array(entries).to_string().into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batches_each_input_under_its_position() {
        let request = batch(&["a.b", "c.d"], &[json!({"json": 1}), json!({"json": 2})]);
        assert!(
            request
                .url
                .starts_with("https://chat.mistral.ai/api/trpc/a.b,c.d?batch=1&input=")
        );
        assert!(
            request
                .url
                .ends_with(&encode(r#"{"0":{"json":1},"1":{"json":2}}"#))
        );
        assert!(request.headers.is_some());
    }

    #[test]
    fn reads_a_payload_and_names_a_signed_out_error() {
        let ok = json!([{"result": {"data": {"json": {"items": []}}}}]);
        assert!(payload(&ok, 0, "x").unwrap()["items"].is_array());
        let out =
            json!([{"error": {"json": {"data": {"code": "UNAUTHORIZED", "httpStatus": 401}}}}]);
        assert_eq!(payload(&out, 0, "x"), Err(SyncError::SignedOut));
        let other =
            json!([{"error": {"json": {"data": {"code": "BAD_REQUEST", "httpStatus": 400}}}}]);
        assert!(matches!(payload(&other, 0, "x"), Err(SyncError::Shape(_))));
        assert!(matches!(
            payload(&json!({}), 0, "x"),
            Err(SyncError::Shape(_))
        ));
    }

    #[test]
    fn sends_the_cursor_back_as_a_date() {
        assert_eq!(list_input(None), json!({"json": {}}));
        let input = list_input(Some("2026-12-01T00:00:00.000Z"));
        assert_eq!(input["meta"]["values"]["cursor"][0], "Date");
    }
}
