//! DeepSeek (chat.deepseek.com).
//!
//! Not yet checked against a real account: every endpoint below is taken from
//! open-source exporters, cited next to it.
//!
//! The site's own UI keeps its token in `localStorage.userToken` as
//! `{"value": "<token>"}` and sends it as a bearer header. Every answer is
//! HTTP 200 with an envelope, `{code, msg, data: {biz_code, biz_msg,
//! biz_data}}`, whose `code` says signed out (40003) or slow down (40029).
//! Sources: nikolaylosev/ai-chat-exporter `docs/platforms-deepseek.md` and
//! `src/adapters/deepseek/adapter.ts`, urzeye/ophel `src/adapters/deepseek.ts`
//! (`getUserToken`, `buildHistoryApiHeaders`), ZM-BAD/headroom
//! `adapters/deepseek.ts` (`readDsUserToken`, `dsApiHeaders`).
//!
//! Attached files are not downloaded: their host, files.deepseeksvc.com,
//! sends no CORS headers, so a page cannot read them (ai-chat-exporter
//! `docs/platforms-deepseek.md` section 5). The conversation keeps their names.

use serde_json::Value;

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, encode, send_json,
    stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "deepseek",
    name: "DeepSeek",
    source: "deepseek-web",
    file_source: "deepseek-web-file",
    home: "https://chat.deepseek.com/robots.txt",
    // The start page, which sends a signed-out visitor to sign in.
    sign_in: "https://chat.deepseek.com/",
    verified: false,
};

const BASE: &str = "https://chat.deepseek.com/api/v0";
/// The most `fetch_page` returns. It refuses fewer than 2 and answers nothing
/// above 100 (ai-chat-exporter `docs/platforms-deepseek.md` section 2).
const PAGE: usize = 100;

/// The token as the site keeps it, and the headers its own UI sends.
/// `x-client-version` makes `history_messages` answer with `fragments`
/// rather than the older flat fields (ophel `src/adapters/deepseek.ts`, the
/// comment above `DEEPSEEK_CLIENT_VERSION`).
const HEADERS: &str = r#"
let token = null;
try {
  const raw = localStorage.getItem("userToken");
  const stored = raw ? JSON.parse(raw) : null;
  token = stored && typeof stored.value === "string" && stored.value ? stored.value : null;
} catch (error) {
  token = null;
}
if (!token) return null;
return {
  Authorization: "Bearer " + token,
  "x-client-platform": "web",
  "x-client-version": "2.5.0",
  "x-client-locale": "en_US",
};
"#;

pub struct Deepseek;

fn request(url: String) -> Request {
    Request::get(url).with_headers(HEADERS)
}

/// `biz_data` of an answer, or what its envelope says went wrong.
fn biz_data(body: &Value) -> Result<&Value, SyncError> {
    match body.get("code").and_then(Value::as_i64) {
        Some(0) => {}
        // INVALID_TOKEN (ai-chat-exporter adapter `get()`, ds-free-api
        // `ds_core/raw-api-reference.md`).
        Some(40003) => return Err(SyncError::SignedOut),
        Some(40029) => return Err(SyncError::Throttled { retry_after: None }),
        Some(code) => return Err(SyncError::Shape(format!("DeepSeek answered code {code}"))),
        None => return Err(SyncError::Shape("the answer has no `code`".to_owned())),
    }
    let data = body
        .get("data")
        .ok_or_else(|| SyncError::Shape("the answer has no `data`".to_owned()))?;
    match data.get("biz_code").and_then(Value::as_i64) {
        Some(0) | None => {}
        Some(code) => {
            return Err(SyncError::Shape(format!(
                "DeepSeek answered biz_code {code}"
            )));
        }
    }
    data.get("biz_data")
        .ok_or_else(|| SyncError::Shape("the answer has no `biz_data`".to_owned()))
}

/// `pinned:updated_at` of the last item: where `fetch_page` goes on from. The
/// cursor is inclusive, so the next page repeats that item and the pass
/// skips it as seen.
fn cursor_of(item: &Value) -> Option<String> {
    let pinned = item.get("pinned").and_then(Value::as_bool).unwrap_or(false);
    let updated = stamp(item.get("updated_at"))?;
    Some(format!("{pinned}:{updated}"))
}

// GET /api/v0/chat_session/fetch_page?count&lte_cursor.pinned&lte_cursor.updated_at
// ai-chat-exporter `src/adapters/deepseek/adapter.ts` list loop and
// `docs/platforms-deepseek.md` section 2, VESTI
// `frontend/src/lib/contents/history/deepseekHistory.ts`.
fn list_url(cursor: Option<&str>) -> String {
    let mut url = format!("{BASE}/chat_session/fetch_page?count={PAGE}");
    match cursor.and_then(|at| at.split_once(':')) {
        Some((pinned, updated)) => url.push_str(&format!(
            "&lte_cursor.pinned={}&lte_cursor.updated_at={}",
            encode(pinned),
            encode(updated)
        )),
        None => url.push_str("&lte_cursor.pinned=false"),
    }
    url
}

/// One page in newest change first order. The site lists pinned chats first,
/// which would end an incremental pass at an old pinned chat.
fn page_of(biz: &Value) -> Result<Page, SyncError> {
    let items = biz
        .get("chat_sessions")
        .and_then(Value::as_array)
        .ok_or_else(|| SyncError::Shape("the chat list has no `chat_sessions`".to_owned()))?;
    let mut ordered: Vec<(f64, Summary)> = Vec::new();
    for item in items {
        let id = text_field(item, "id", "a listed chat")?;
        let updated = stamp(item.get("updated_at"))
            .ok_or_else(|| SyncError::Shape("a listed chat has no `updated_at`".to_owned()))?;
        let when = item
            .get("updated_at")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        ordered.push((
            when,
            Summary {
                created: stamp(item.get("inserted_at")),
                id: id.to_owned(),
                updated,
                title: None,
            },
        ));
    }
    ordered.sort_by(|a, b| b.0.total_cmp(&a.0));
    let more = biz
        .get("has_more")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(Page {
        items: ordered.into_iter().map(|(_, summary)| summary).collect(),
        next: if more {
            items.last().and_then(cursor_of)
        } else {
            None
        },
    })
}

impl Service for Deepseek {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    // GET /api/v0/users/current: ds-free-api `ds_core/raw-api-reference.md`
    // section 0.2. Only its envelope is read.
    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let body = send_json(transport, &request(format!("{BASE}/users/current")))?;
        biz_data(&body)?;
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let body = send_json(transport, &request(list_url(cursor)))?;
        page_of(biz_data(&body)?)
    }

    // GET /api/v0/chat/history_messages?chat_session_id: the whole tree in one
    // answer. ai-chat-exporter `docs/platforms-deepseek.md` section 3, ophel
    // `src/adapters/deepseek.ts`, ctxport
    // `packages/core-plugins/src/plugins/deepseek/plugin.ts` (`fetchHistory`).
    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let url = format!(
            "{BASE}/chat/history_messages?chat_session_id={}",
            encode(&summary.id)
        );
        let response = super::service::checked(transport.send(&request(url))?)?;
        let body: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("a chat was not JSON".to_owned()))?;
        if !biz_data(&body)?
            .get("chat_messages")
            .is_some_and(Value::is_array)
        {
            return Err(SyncError::Shape("a chat has no `chat_messages`".to_owned()));
        }
        Ok(response.body.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn envelope(code: i64, biz: Value) -> Value {
        json!({"code": code, "msg": "", "data": {"biz_code": 0, "biz_msg": "", "biz_data": biz}})
    }

    #[test]
    fn reads_the_envelope_and_its_refusals() {
        assert_eq!(
            biz_data(&envelope(0, json!({"a": 1}))).unwrap(),
            &json!({"a": 1})
        );
        assert_eq!(
            biz_data(&envelope(40003, json!(null))),
            Err(SyncError::SignedOut)
        );
        assert!(matches!(
            biz_data(&envelope(40029, json!(null))),
            Err(SyncError::Throttled { .. })
        ));
        assert!(matches!(biz_data(&json!({})), Err(SyncError::Shape(_))));
        let refused = json!({"code": 0, "data": {"biz_code": 7, "biz_data": null}});
        assert!(matches!(biz_data(&refused), Err(SyncError::Shape(_))));
    }

    #[test]
    fn pages_by_the_last_item_and_puts_pinned_chats_in_their_place() {
        let biz = json!({"has_more": true, "chat_sessions": [
            {"id": "pinned-old", "pinned": true, "updated_at": 1_700_000_000.5},
            {"id": "new", "pinned": false, "updated_at": 1_790_000_000.25},
            {"id": "older", "pinned": false, "updated_at": 1_780_000_000.0}
        ]});
        let page = page_of(&biz).unwrap();
        let ids: Vec<_> = page.items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["new", "older", "pinned-old"]);
        assert_eq!(page.items[0].updated, "1790000000.25");
        assert_eq!(page.next.as_deref(), Some("false:1780000000.0"));
        assert_eq!(
            list_url(page.next.as_deref()),
            format!(
                "{BASE}/chat_session/fetch_page?count=100&lte_cursor.pinned=false&lte_cursor.updated_at=1780000000.0"
            )
        );
        assert_eq!(
            list_url(None),
            format!("{BASE}/chat_session/fetch_page?count=100&lte_cursor.pinned=false")
        );
        let last = json!({"has_more": false, "chat_sessions": [{"id": "a", "updated_at": 1.0}]});
        assert_eq!(page_of(&last).unwrap().next, None);
        assert!(page_of(&json!({"sessions": []})).is_err());
    }

    #[test]
    fn the_token_is_read_in_the_page_and_never_leaves_it() {
        assert!(HEADERS.contains("localStorage.getItem(\"userToken\")"));
        assert!(HEADERS.contains("if (!token) return null;"));
    }
}
