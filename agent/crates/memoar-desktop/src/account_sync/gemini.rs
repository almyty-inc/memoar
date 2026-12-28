//! Gemini (gemini.google.com). Unverified: built from public sources only.
//!
//! The web app reads through Google's `batchexecute` endpoint: a form POST
//! naming one RPC and its positional argument, answered with length-prefixed
//! chunks whose `wrb.fr` entry carries the RPC's answer as a JSON string.
//! `MaZiqc` lists conversations and `hNvQHb` reads one conversation's turns,
//! newest first, a page at a time. Both pass a cursor at index 1 of the answer.
//!
//! Sources, read 2026-12-28:
//! - RPC ids, endpoint, form fields (`f.req`, `at`) and query parameters:
//!   github.com/HanaokaYuzu/Gemini-API, `src/gemini_webapi/constants.py`
//!   (`GRPC.LIST_CONVERSATIONS`, `GRPC.LIST_CONVERSATION_TURNS`,
//!   `Endpoint.BATCH_EXEC`) and `src/gemini_webapi/client.py`
//!   (`_batch_execute`), commit f14269a.
//! - Paging arguments and cursors, list entry positions (id 0, title 1,
//!   `[seconds, nanos]` update time 5), the `X-Same-Domain` header and the
//!   `SNlM0e` token read from the `/app` page: github.com/kenn-io/agentsview,
//!   `frontend/chrome-extension/gemini_fetch.js` and
//!   `internal/importer/gemini_apps_sync.go`, commit 1282720.
//!
//! The request token (`SNlM0e`) sits in the `/app` page's inline data. A form
//! script reads it inside the page and appends it to the body, so it never
//! reaches the app. The optional `bl` and `f.sid` query parameters, which the
//! page also holds, are left out: both sources treat them as optional.
//! UNVERIFIED: that `robots.txt` serves as a light home page on this origin,
//! and that the default account is the one at `/app` (no `/u/<n>` prefix).
//! Attachments are not read: no public source names a download for them.

use serde_json::{Value, json};

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked, encode,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "gemini",
    name: "Gemini",
    source: "gemini-web",
    file_source: "gemini-web-file",
    home: "https://gemini.google.com/robots.txt",
    sign_in: "https://gemini.google.com/app",
};

/// github.com/HanaokaYuzu/Gemini-API `constants.py`, `Endpoint.BATCH_EXEC`.
const ENDPOINT: &str = "https://gemini.google.com/_/BardChatUi/data/batchexecute";
/// `GRPC.LIST_CONVERSATIONS` in the same file.
const LIST: &str = "MaZiqc";
/// `GRPC.LIST_CONVERSATION_TURNS` in the same file.
const TURNS: &str = "hNvQHb";
/// Chats per list page. agentsview asks for 20.
const PAGE: u32 = 20;
/// Turns per conversation page.
const TURN_PAGE: u32 = 50;
/// Pages of turns read for one conversation before it is refused as too long.
const MAX_TURN_PAGES: usize = 40;

#[path = "gemini_rpc.rs"]
mod rpc;

/// Same-origin marker both sources send with every batchexecute call.
const HEADERS: &str = r#"return { "X-Same-Domain": "1" };"#;

/// Reads `SNlM0e` from the app page as agentsview's `geminiSession` does,
/// keeps it in the page for five minutes, and answers `null` for a session
/// that holds none (signed out).
const FORM: &str = r#"
const cache = globalThis.__memoarGemini;
if (!cache || Date.now() - cache.at > 300000) {
  const response = await fetch("/app", { credentials: "include" });
  if (!response.ok) return response;
  const html = await response.text();
  const found = /"SNlM0e":"((?:[^"\\]|\\.)*)"/.exec(html);
  if (!found) return null;
  globalThis.__memoarGemini = { token: JSON.parse('"' + found[1] + '"'), at: Date.now() };
}
return "&at=" + encodeURIComponent(globalThis.__memoarGemini.token);
"#;

pub struct Gemini;

/// One batchexecute call of `rpc` with `args`.
fn request(rpc: &str, args: &Value) -> Request {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.subsec_nanos());
    let reqid = 100_000 + nanos % 900_000;
    let url = format!("{ENDPOINT}?rpcids={rpc}&source-path=%2Fapp&hl=en&_reqid={reqid}&rt=c");
    let freq = json!([[[rpc, args.to_string(), null, "generic"]]]).to_string();
    Request::post_form(url, format!("f.req={}", encode(&freq)))
        .with_headers(HEADERS)
        .with_form(FORM)
}

fn list_args(cursor: Option<&str>) -> Value {
    match cursor {
        Some(cursor) => json!([PAGE, cursor]),
        None => json!([PAGE]),
    }
}

/// agentsview `gemini_fetch.js`, `geminiArguments` for `hNvQHb`.
fn turn_args(chat: &str, cursor: Option<&str>) -> Value {
    json!([chat, TURN_PAGE, cursor, 1, [0], [4], null, 1])
}

fn call(transport: &mut dyn Transport, rpc_id: &str, args: &Value) -> Result<Value, SyncError> {
    let response = checked(transport.send(&request(rpc_id, args))?)?;
    rpc::payload(&response.body, rpc_id)
}

impl Service for Gemini {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn verified(&self) -> bool {
        false
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let payload = call(transport, LIST, &json!([1]))?;
        rpc::list_page(&payload)?;
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let payload = call(transport, LIST, &list_args(cursor))?;
        rpc::list_page(&payload)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let mut pages = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let payload = call(transport, TURNS, &turn_args(&summary.id, cursor.as_deref()))?;
            let (count, next) = rpc::turn_page(&payload)?;
            pages.push(payload);
            match next {
                Some(next) if count > 0 && cursor.as_deref() != Some(next.as_str()) => {
                    cursor = Some(next);
                }
                _ => break,
            }
            if pages.len() >= MAX_TURN_PAGES {
                return Err(SyncError::Shape(format!(
                    "a conversation runs past {MAX_TURN_PAGES} pages of turns"
                )));
            }
        }
        Ok(rpc::document(summary, pages).into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_is_a_form_post_with_the_token_added_in_the_page() {
        let request = request(LIST, &list_args(Some("next one")));
        assert!(
            request
                .url
                .starts_with(&format!("{ENDPOINT}?rpcids=MaZiqc&"))
        );
        assert!(request.url.ends_with("&rt=c"));
        let super::super::service::Method::Post { body, content_type } = &request.method else {
            panic!("a batchexecute call is a POST");
        };
        assert!(content_type.starts_with("application/x-www-form-urlencoded"));
        let freq = body.strip_prefix("f.req=").unwrap();
        assert!(!body.contains("at="), "the token is added in the page");
        assert!(freq.contains("MaZiqc") && freq.contains("next%20one"));
        assert_eq!(request.form, Some(FORM));
        assert_eq!(request.headers, Some(HEADERS));
    }

    #[test]
    fn turn_arguments_carry_the_chat_and_the_cursor() {
        assert_eq!(
            turn_args("c_1", None).to_string(),
            r#"["c_1",50,null,1,[0],[4],null,1]"#
        );
        assert_eq!(turn_args("c_1", Some("k")).get(2), Some(&json!("k")));
        assert_eq!(list_args(None), json!([20]));
    }
}
