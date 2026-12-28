//! Microsoft Copilot, consumer (copilot.microsoft.com). Unverified: built from
//! public sources only.
//!
//! The site lists conversations from `/c/api/conversations?api-version=2`,
//! which pages with a relative `next` URL, and reads one from
//! `/c/api/conversations/<id>/history?api-version=2`. Both want the chat
//! token as a bearer header next to the cookies. The site keeps that token in
//! an MSAL access-token entry in `localStorage` whose `target` names `ChatAI`.
//!
//! Sources, read 2026-12-28:
//! - Both endpoints, `api-version=2`, the bearer header and the history shape
//!   (`results[]`, `author.type`, `createdAt`, `content[]`): Greasy Fork script
//!   532612 "Copilot Conversation Exporter" 2.0.0,
//!   update.greasyfork.org/scripts/532612.user.js (`fetchJSON`,
//!   `fetchConversationHistory`, `fetchConversationsList`).
//! - Paging by `next`, kept on the same host and path:
//!   github.com/Anant/tekt.orbiter, `browser-extension/providers/copilot.js`
//!   (`copilotListUrl`, `copilotRows`), commit 4b8e168.
//! - The token in `localStorage`: github.com/JLBcode-code/windows-copilot-agent,
//!   `src/browser-session.ts` (`findPageToken`), commit 2d2d522.
//!
//! UNVERIFIED: the list's change stamp (`updatedAt`, else `createdAt`, as
//! tekt.orbiter guesses). tekt.orbiter also reports that late in 2026 this
//! host began redirecting to copilot.com, whose history is a different API
//! (`/resources/app-shell-action`). If so, this adapter answers with a shape
//! error until it is moved over. Attachments are not read: no public source
//! names a download for them.

use serde_json::{Value, json};

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, encode, send_json,
    stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "copilot",
    name: "Microsoft Copilot",
    source: "copilot-web",
    file_source: "copilot-web-file",
    // The app itself, so MSAL keeps the chat token in storage fresh.
    home: "https://copilot.microsoft.com/",
    sign_in: "https://copilot.microsoft.com/",
};

const ORIGIN: &str = "https://copilot.microsoft.com";
const LIST: &str = "/c/api/conversations";

/// windows-copilot-agent `findPageToken`, in the page: the `ChatAI` access
/// token, else any access token, else `null` for a signed-out session.
const HEADERS: &str = r#"
let token = null, fallback = null;
for (let index = 0; index < localStorage.length; index += 1) {
  const value = localStorage.getItem(localStorage.key(index) || "");
  if (!value || !value.includes('"credentialType":"AccessToken"')) continue;
  try {
    const entry = JSON.parse(value);
    if (entry.secret && entry.target && entry.target.includes("ChatAI")) { token = entry.secret; break; }
    if (entry.secret && !fallback) fallback = entry.secret;
  } catch (error) {}
}
token = token || fallback;
if (!token) return null;
return { Authorization: "Bearer " + token };
"#;

pub struct Copilot;

fn request(url: String) -> Request {
    Request::get(url).with_headers(HEADERS)
}

/// The URL of the page at `cursor`: the first page, or a `next` link on the
/// same host and path. Anything else ends the list.
fn list_url(cursor: Option<&str>) -> Option<String> {
    let Some(next) = cursor else {
        return Some(format!("{ORIGIN}{LIST}?api-version=2"));
    };
    let path = next.strip_prefix(ORIGIN).unwrap_or(next);
    let route = path.split('?').next().unwrap_or(path);
    (route == LIST).then(|| format!("{ORIGIN}{path}"))
}

/// The list's rows and its next link.
fn rows(body: &Value) -> Result<(&Vec<Value>, Option<String>), SyncError> {
    let rows = body
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| SyncError::Shape("the conversation list has no `results`".to_owned()))?;
    let next = body
        .get("next")
        .and_then(Value::as_str)
        .filter(|next| !next.is_empty() && list_url(Some(next)).is_some())
        .map(str::to_owned);
    Ok((rows, next))
}

impl Service for Copilot {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn verified(&self) -> bool {
        false
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let url = list_url(None).unwrap_or_default();
        rows(&send_json(transport, &request(url))?)?;
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let Some(url) = list_url(cursor) else {
            return Ok(Page::default());
        };
        let body = send_json(transport, &request(url))?;
        let (items, next) = rows(&body)?;
        let mut page = Page::default();
        for item in items {
            let id = text_field(item, "id", "a listed conversation")?;
            let updated = stamp(item.get("updatedAt"))
                .or_else(|| stamp(item.get("createdAt")))
                .unwrap_or_default();
            page.items.push(Summary {
                created: stamp(item.get("createdAt")),
                id: id.to_owned(),
                updated,
                title: item.get("title").and_then(Value::as_str).map(str::to_owned),
            });
        }
        page.next = next.filter(|_| !page.items.is_empty());
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let url = format!(
            "{ORIGIN}{LIST}/{}/history?api-version=2",
            encode(&summary.id)
        );
        let history = send_json(transport, &request(url))?;
        if !history.get("results").is_some_and(Value::is_array) {
            return Err(SyncError::Shape(
                "a conversation has no `results`".to_owned(),
            ));
        }
        // The history names no title or id, so the list's are kept beside it.
        let document = json!({
            "format": "copilot-web",
            "id": summary.id,
            "title": summary.title,
            "updated": summary.updated,
            "history": history,
        });
        Ok(document.to_string().into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_next_links_only_on_the_list_path() {
        assert_eq!(
            list_url(None).as_deref(),
            Some("https://copilot.microsoft.com/c/api/conversations?api-version=2")
        );
        assert_eq!(
            list_url(Some("/c/api/conversations?api-version=2&cursor=x")).as_deref(),
            Some("https://copilot.microsoft.com/c/api/conversations?api-version=2&cursor=x")
        );
        assert!(
            list_url(Some(
                "https://copilot.microsoft.com/c/api/conversations?c=1"
            ))
            .is_some()
        );
        assert_eq!(
            list_url(Some("https://elsewhere.invalid/c/api/conversations")),
            None
        );
        assert_eq!(list_url(Some("/c/api/conversations/x/history")), None);
    }

    #[test]
    fn reads_rows_and_drops_a_foreign_next_link() {
        let body = json!({"results": [{"id": "a"}], "next": "/c/api/conversations?p=2"});
        let (items, next) = rows(&body).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(next.as_deref(), Some("/c/api/conversations?p=2"));
        let (_, next) = rows(&json!({"results": [], "next": "https://x.invalid/"})).unwrap();
        assert_eq!(next, None);
        assert!(rows(&json!({"items": []})).is_err());
    }
}
