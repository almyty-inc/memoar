//! Z.ai (chat.z.ai), the GLM chat.
//!
//! Not yet checked against a real account. Z.ai is a fork of Open WebUI. Its
//! token is the JWT in `localStorage.token` (izaart95-jpg/GLM-Free-API
//! `README.md`), sent as a bearer header, which Open WebUI accepts beside the
//! `token` cookie (open-webui/open-webui `backend/open_webui/utils/auth.py`,
//! xiaoY233/Chat2API `src/main/proxy/adapters/zai.ts`).
//!
//! UNVERIFIED: the list and chat endpoints and their shapes are Open WebUI's
//! own (`backend/open_webui/routers/chats.py`, `models/chats.py`,
//! `src/lib/apis/chats/index.ts`). No Z.ai client confirms them, though the
//! chat bodies Z.ai proxies post to `/api/v1/chats/new` use the same
//! `chat.history.messages` tree (orbitoo/zai2api `src/zai2api/zai_client.py`
//! `create_chat`). Attached files are not downloaded: how Z.ai names them in a
//! message is not known.

use serde_json::Value;

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked, encode,
    send_json, stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "zai",
    name: "Z.ai",
    source: "zai-web",
    file_source: "zai-web-file",
    home: "https://chat.z.ai/robots.txt",
    // The start page, which offers sign-in to a signed-out visitor.
    sign_in: "https://chat.z.ai/",
    verified: false,
};

const BASE: &str = "https://chat.z.ai/api/v1";

const HEADERS: &str = r#"
const token = localStorage.getItem("token");
if (!token) return null;
return { Authorization: "Bearer " + token };
"#;

pub struct Zai;

fn request(url: String) -> Request {
    Request::get(url).with_headers(HEADERS)
}

/// Whether the session user is a person rather than a guest. Z.ai has handed
/// out guest tokens (hmjz100/Z.ai2api `app.py` `token()`), so a 200 alone
/// proves nothing.
fn signed_in(user: &Value) -> bool {
    let email = user
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let role = user.get("role").and_then(Value::as_str).unwrap_or_default();
    !email.is_empty() && role != "guest" && role != "pending"
}

// GET /api/v1/chats/?page=N: newest change first, sixty to a page, pinned
// chats only with `include_pinned` (open-webui `routers/chats.py`
// `get_session_user_chat_list`).
fn list_url(page: usize) -> String {
    format!("{BASE}/chats/?page={page}&include_pinned=true")
}

fn page_of(body: &Value, number: usize) -> Result<Page, SyncError> {
    let items = body
        .as_array()
        .ok_or_else(|| SyncError::Shape("the chat list is not a list".to_owned()))?;
    let mut page = Page::default();
    for item in items {
        let id = text_field(item, "id", "a listed chat")?;
        let updated = stamp(item.get("updated_at"))
            .or_else(|| stamp(item.get("created_at")))
            .ok_or_else(|| SyncError::Shape("a listed chat has no `updated_at`".to_owned()))?;
        page.items.push(Summary {
            created: stamp(item.get("created_at")),
            id: id.to_owned(),
            updated,
            title: None,
        });
    }
    page.next = (!items.is_empty()).then(|| (number + 1).to_string());
    Ok(page)
}

impl Service for Zai {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    // GET /api/v1/auths/: the session user (open-webui `routers/auths.py`
    // `get_session_user`, orbitoo/zai2api `ensure_session`).
    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let user = send_json(transport, &request(format!("{BASE}/auths/")))?;
        if signed_in(&user) {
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
        let number: usize = cursor.and_then(|at| at.parse().ok()).unwrap_or(1);
        let body = send_json(transport, &request(list_url(number)))?;
        page_of(&body, number)
    }

    // GET /api/v1/chats/<id> (open-webui `src/lib/apis/chats/index.ts`
    // `getChatById`, `ChatResponse` in `models/chats.py`).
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
        if !body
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
    fn a_guest_session_is_signed_out() {
        assert!(signed_in(
            &json!({"email": "person@example.invalid", "role": "user"})
        ));
        assert!(!signed_in(&json!({"email": "", "role": "user"})));
        assert!(!signed_in(
            &json!({"email": "guest@example.invalid", "role": "guest"})
        ));
        assert!(!signed_in(&json!({})));
    }

    #[test]
    fn pages_until_an_empty_page() {
        let body = json!([
            {"id": "a", "title": "t", "updated_at": 1_764_660_000, "created_at": 1_764_659_000}
        ]);
        let page = page_of(&body, 1).unwrap();
        assert_eq!(page.items[0].updated, "1764660000");
        assert_eq!(page.next.as_deref(), Some("2"));
        assert_eq!(page_of(&json!([]), 2).unwrap().next, None);
        assert!(page_of(&json!({"data": []}), 1).is_err());
        assert_eq!(
            list_url(3),
            format!("{BASE}/chats/?page=3&include_pinned=true")
        );
    }
}
