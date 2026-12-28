//! Perplexity (perplexity.ai threads).
//!
//! The site's own UI reads the session from `/api/auth/session`, lists the
//! library's threads by POSTing to `/rest/thread/list_ask_threads` (newest
//! first, paged by offset) and opens one from `/rest/thread/<uuid>`, paged by
//! `next_cursor`. The session cookie authenticates. Every client also sends
//! the app's client and version headers, without which the list is said to
//! come back empty. Sources, all read 2026-12:
//!
//! - `/api/auth/session`: clappingmonkey/Deplexity `internal/api/user.go`
//!   (`ValidateSession`), RobertBiehl/convos `src/ai_convos/cli.py`
//!   (`perplexity_account`).
//! - `list_ask_threads`: clappingmonkey/Deplexity `internal/api/threads.go`
//!   and `internal/api/types.go` (`ThreadListRequest`), byteowlz/hstry
//!   `extension/providers/perplexity.js`, simwai/perplexity-ai-export
//!   `src/scraper/library-discovery.ts`.
//! - `/rest/thread/<uuid>` with its query: clappingmonkey/Deplexity
//!   `internal/api/threads.go` (`threadPagePath`).
//! - The headers: clappingmonkey/Deplexity `internal/client/client.go`
//!   (`setHeaders`), Automations-Project/VSCode-Perplexity-MCP
//!   `packages/mcp-server/src/client.ts`.
//!
//! Files are not fetched: no source reads the shape of an entry's
//! `attachments`.

use serde_json::{Value, json};

use super::service::{
    Account, Method, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked,
    encode, send_json, stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "perplexity",
    name: "Perplexity",
    source: "perplexity-web",
    file_source: "perplexity-web-file",
    // UNVERIFIED: that www.perplexity.ai serves a robots.txt. Any page on the
    // origin works for the requests.
    home: "https://www.perplexity.ai/robots.txt",
    sign_in: "https://www.perplexity.ai/",
    verified: false,
};

const ORIGIN: &str = "https://www.perplexity.ai";
/// The app version every source sends. simwai's exporter reads it from the
/// page's own requests instead, so it may move.
const VERSION: &str = "version=2.18&source=default";
const PAGE: usize = 50;
/// The most entry pages one thread is read in.
const MAX_PAGES: usize = 50;

const HEADERS: &str = r#"return { "x-app-apiclient": "default", "x-app-apiversion": "2.18" };"#;

pub struct Perplexity;

fn list_request(offset: usize) -> Request {
    Request {
        url: format!("{ORIGIN}/rest/thread/list_ask_threads?{VERSION}"),
        method: Method::Post {
            body: json!({
                "limit": PAGE,
                "ascending": false,
                "offset": offset,
                "search_term": "",
            })
            .to_string(),
            content_type: "application/json",
        },
        headers: Some(HEADERS),
        form: None,
        binary: false,
        anonymous: false,
    }
}

fn thread_url(id: &str, cursor: Option<&str>) -> String {
    let mut url = format!(
        "{ORIGIN}/rest/thread/{}?with_schematized_response=true&{VERSION}&limit=100&offset=0\
         &from_first=true&supported_block_use_cases=answer_modes\
         &supported_block_use_cases=preserve_latex",
        encode(id)
    );
    if let Some(cursor) = cursor {
        url.push_str("&cursor=");
        url.push_str(&encode(cursor));
    }
    url
}

/// The cursor of the next entry page, when there is one. Deplexity stops on
/// a missing cursor even when `has_next_page` says more.
fn next_cursor(body: &Value) -> Option<String> {
    let more = body.get("has_next_page").and_then(Value::as_bool) == Some(true);
    let cursor = body.get("next_cursor").and_then(Value::as_str)?;
    (more && !cursor.is_empty()).then(|| cursor.to_owned())
}

fn entries(body: &Value) -> Result<&Vec<Value>, SyncError> {
    body.get("entries")
        .and_then(Value::as_array)
        .ok_or_else(|| SyncError::Shape("a thread has no `entries`".to_owned()))
}

/// The key an entry is told apart by: a cursor boundary can repeat one.
fn entry_key(entry: &Value) -> Option<&str> {
    entry
        .get("uuid")
        .or_else(|| entry.get("backend_uuid"))
        .and_then(Value::as_str)
}

impl Service for Perplexity {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let url = format!("{ORIGIN}/api/auth/session?{VERSION}");
        let response = transport.send(&Request::get(url))?;
        // Deplexity reads 401 and 403 as signed out. convos sees `{}`.
        if matches!(response.status, 401 | 403) {
            return Err(SyncError::SignedOut);
        }
        let response = checked(response)?;
        let session: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("the session was not JSON".to_owned()))?;
        let user = session.get("user");
        let named = ["id", "email"].iter().any(|field| {
            user.and_then(|user| user.get(*field))
                .and_then(Value::as_str)
                .is_some_and(|value| !value.is_empty())
        });
        if named {
            Ok(Account::default())
        } else {
            Err(SyncError::SignedOut)
        }
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let offset: usize = cursor.and_then(|at| at.parse().ok()).unwrap_or(0);
        let body = send_json(transport, &list_request(offset))?;
        let items = body
            .as_array()
            .ok_or_else(|| SyncError::Shape("the thread list is not a list".to_owned()))?;
        let mut page = Page::default();
        for item in items {
            let id = text_field(item, "uuid", "a listed thread")?;
            let updated = stamp(item.get("last_query_datetime")).ok_or_else(|| {
                SyncError::Shape("a listed thread has no `last_query_datetime`".to_owned())
            })?;
            page.items.push(Summary {
                created: None,
                id: id.to_owned(),
                updated,
                title: None,
            });
        }
        let more = items
            .last()
            .and_then(|last| last.get("has_next_page"))
            .and_then(Value::as_bool)
            .unwrap_or(items.len() >= PAGE);
        page.next = (more && !items.is_empty()).then(|| (offset + items.len()).to_string());
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let request = Request::get(thread_url(&summary.id, None)).with_headers(HEADERS);
        let response = checked(transport.send(&request)?)?;
        let mut first: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("a thread was not JSON".to_owned()))?;
        entries(&first)?;
        let Some(mut cursor) = next_cursor(&first) else {
            // The common case: the thread exactly as the site answered it.
            return Ok(response.body.into_bytes());
        };
        // A long thread: later pages' entries join the first page's, once each.
        let mut all = entries(&first)?.clone();
        for _ in 1..MAX_PAGES {
            let request =
                Request::get(thread_url(&summary.id, Some(&cursor))).with_headers(HEADERS);
            let page = send_json(transport, &request)?;
            for entry in entries(&page)? {
                let key = entry_key(entry);
                if key.is_none() || !all.iter().any(|known| entry_key(known) == key) {
                    all.push(entry.clone());
                }
            }
            match next_cursor(&page) {
                Some(next) if next != cursor => cursor = next,
                _ => break,
            }
        }
        first["entries"] = Value::Array(all);
        first["has_next_page"] = Value::Bool(false);
        first["next_cursor"] = Value::Null;
        Ok(first.to_string().into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_by_offset_with_the_app_headers() {
        let request = list_request(100);
        assert!(
            request
                .url
                .ends_with("/rest/thread/list_ask_threads?version=2.18&source=default")
        );
        let Method::Post { body, .. } = &request.method else {
            panic!("the list is a POST");
        };
        assert_eq!(serde_json::from_str::<Value>(body).unwrap()["offset"], 100);
        assert!(request.headers.is_some());
    }

    #[test]
    fn reads_on_only_while_a_cursor_says_so() {
        assert_eq!(
            next_cursor(&json!({"has_next_page": true, "next_cursor": "c"})),
            Some("c".to_owned())
        );
        assert_eq!(next_cursor(&json!({"has_next_page": true})), None);
        assert_eq!(
            next_cursor(&json!({"has_next_page": false, "next_cursor": "c"})),
            None
        );
        assert!(thread_url("t", Some("a b")).ends_with("&cursor=a%20b"));
    }
}
