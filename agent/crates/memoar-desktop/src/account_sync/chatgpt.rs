//! ChatGPT (chatgpt.com).
//!
//! The site's own UI lists conversations from
//! `/backend-api/conversations?offset&limit&order=updated` and opens one from
//! `/backend-api/conversation/<id>`. Both want the session's access token as a
//! bearer header, which the site reads from `/api/auth/session`. The header
//! script below does the same inside the page, so the token stays there.

use serde_json::Value;

use super::service::{
    Account, Page, Request, Service, ServiceInfo, SyncError, Transport, checked, encode, send_json,
    stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "chatgpt",
    name: "ChatGPT",
    source: "chatgpt-web",
    file_source: "chatgpt-web-file",
    home: "https://chatgpt.com/robots.txt",
    sign_in: "https://chatgpt.com/auth/login",
    verified: true,
};

const BASE: &str = "https://chatgpt.com/backend-api";
/// The most the list endpoint returns in one page.
const PAGE: usize = 100;

#[path = "chatgpt_files.rs"]
mod files;

/// Reads the access token the way the site does, keeps it in the page for
/// ten minutes, and answers `null` when the session has none.
const HEADERS: &str = r#"
const cache = globalThis.__memoarChatgpt;
if (!cache || Date.now() - cache.at > 600000) {
  const response = await fetch("/api/auth/session", { credentials: "include" });
  if (!response.ok) return response;
  const session = await response.json();
  if (!session || typeof session.accessToken !== "string") return null;
  globalThis.__memoarChatgpt = { token: session.accessToken, at: Date.now() };
}
return { Authorization: "Bearer " + globalThis.__memoarChatgpt.token };
"#;

pub struct Chatgpt;

fn request(url: String) -> Request {
    Request::get(url).with_headers(HEADERS)
}

fn list_url(offset: usize, limit: usize) -> String {
    format!("{BASE}/conversations?offset={offset}&limit={limit}&order=updated")
}

/// The page after the one at `offset` that held `count` items, if any.
fn next_offset(body: &Value, offset: usize, count: usize) -> Option<String> {
    if count == 0 {
        return None;
    }
    let end = offset + count;
    let more = match body.get("total").and_then(Value::as_u64) {
        Some(total) => (end as u64) < total,
        None => count >= PAGE,
    };
    more.then(|| end.to_string())
}

impl Service for Chatgpt {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn files(&self) -> Option<&dyn crate::account_sync::files::Files> {
        Some(&files::ChatgptFiles)
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let body = send_json(transport, &request(list_url(0, 1)))?;
        if body.get("items").is_some_and(Value::is_array) {
            Ok(Account::default())
        } else {
            Err(SyncError::Shape(
                "the conversation list has no `items`".to_owned(),
            ))
        }
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let offset = cursor.and_then(|at| at.parse().ok()).unwrap_or(0);
        let body = send_json(transport, &request(list_url(offset, PAGE)))?;
        let items = body
            .get("items")
            .and_then(Value::as_array)
            .ok_or_else(|| SyncError::Shape("the conversation list has no `items`".to_owned()))?;
        let mut page = Page::default();
        for item in items {
            let id = text_field(item, "id", "a listed conversation")?;
            let updated = stamp(item.get("update_time"))
                .or_else(|| stamp(item.get("create_time")))
                .ok_or_else(|| {
                    SyncError::Shape("a listed conversation has no `update_time`".to_owned())
                })?;
            page.items.push(super::service::Summary {
                created: stamp(item.get("create_time")),
                id: id.to_owned(),
                updated,
                title: None,
            });
        }
        page.next = next_offset(&body, offset, items.len());
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &super::service::Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let url = format!("{BASE}/conversation/{}", encode(&summary.id));
        let response = checked(transport.send(&request(url))?)?;
        let body: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("a conversation was not JSON".to_owned()))?;
        if body.get("mapping").is_none() {
            return Err(SyncError::Shape(
                "a conversation has no `mapping`".to_owned(),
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
    fn pages_until_the_total_is_reached() {
        assert_eq!(
            next_offset(&json!({"total": 250}), 0, 100),
            Some("100".to_owned())
        );
        assert_eq!(next_offset(&json!({"total": 250}), 200, 50), None);
        assert_eq!(next_offset(&json!({}), 0, 100), Some("100".to_owned()));
        assert_eq!(next_offset(&json!({}), 100, 7), None);
        assert_eq!(next_offset(&json!({"total": 9}), 0, 0), None);
    }
}
