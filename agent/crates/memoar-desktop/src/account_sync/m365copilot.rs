//! Microsoft 365 Copilot Chat (m365.cloud.microsoft). Unverified: built from
//! public sources only.
//!
//! A different backend from consumer Copilot, so a service of its own. The
//! web app reads history from Substrate: `GetChats` lists conversations and
//! pages with `syncState`, `GetConversation` returns one with its `messages`.
//! Both take their arguments as a JSON `request` query parameter and want a
//! bearer token for `https://substrate.office.com/sydney/.default` with
//! mailbox routing headers. The app keeps that token in `localStorage`,
//! encrypted with a key held in the `msal.cache.encryption` cookie. The header
//! script decrypts it in the page, so the token never reaches the app.
//!
//! Sources, read 2026-12-28:
//! - Endpoints, request fields, `variants`, headers, `syncState` paging and
//!   the token's storage and decryption: github.com/genkidama37/
//!   m365-copilot-chat-exporter, `copilot-chat-capture.user.js`
//!   (`substrateGet`, `fetchAllChatIds`, `fetchConversation`, `getMsalIds`,
//!   `getAccessToken`), commit 1d0f23b, adapted there from
//!   github.com/ganyuke/copilot-exporter `src/token.ts`, commit a1baff6.
//! - The conversation shape (`messages[]`, `messageId`, `author`, `text`,
//!   `createdAt`, `messageType`): github.com/ganyuke/copilot-exporter,
//!   `src/api.ts`, commit a1baff6.
//!
//! Work and school accounts only: `x-scenario` is `OfficeWebIncludedCopilot`.
//! UNVERIFIED: personal Microsoft accounts need another scenario value
//! (github.com/peasshoter/copilot-chat-exporter `src/page.js`, `buildHeaders`)
//! and answer 403 here, which reads as a throttle. The token is refreshed only
//! while the app page runs, so `home` is the app itself. Attachments are not
//! read: no public source names a download for them.

use serde_json::{Value, json};

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, encode, send_json,
    stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "m365copilot",
    name: "Microsoft 365 Copilot",
    source: "m365copilot-web",
    file_source: "m365copilot-web-file",
    home: "https://m365.cloud.microsoft/chat",
    sign_in: "https://m365.cloud.microsoft/chat",
};

const BASE: &str = "https://substrate.office.com/m365Copilot";
/// genkidama37 `DEFAULT_VARIANTS`, sent with `GetChats`.
const VARIANTS: &str = "feature.EnableLastMessageForGetChats,feature.EnableMRUAgents,feature.EnableHasLoopPages,feature.EnableIsInputControlInGptItem";
const PAGE: u32 = 50;

/// genkidama37 `getMsalIds` and `getAccessToken`, in the page. `null` when the
/// session holds no account or no Substrate token.
const HEADERS: &str = r#"
const clientId = "c0ab8ce9-e9a0-42e7-b064-33d422df41f1";
const scope = "https://substrate.office.com/sydney/.default";
const bytes = (text) => {
  let s = text.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.codePointAt(0) || 0);
};
const keys = JSON.parse(localStorage.getItem("msal.3.account.keys") || localStorage.getItem("msal.account.keys") || "[]");
if (!Array.isArray(keys) || keys.length === 0) return null;
const parts = keys[0].split("|");
const home = parts[0];
const tenant = parts[2] || (home.includes(".") ? home.split(".")[1] : "");
const oid = home.includes(".") ? home.split(".")[0] : home;
let stored = null;
const index = JSON.parse(localStorage.getItem("msal.3.token.keys." + clientId) || "{}");
const named = (index.accessToken || []).find((key) => key.includes(scope));
if (named) stored = localStorage.getItem(named);
for (let i = 0; !stored && i < localStorage.length; i += 1) {
  const key = localStorage.key(i);
  if (key && key.includes("accesstoken") && key.includes(scope)) stored = localStorage.getItem(key);
}
const cookie = document.cookie.match(/(^|;)\s*msal\.cache\.encryption\s*=\s*([^;]+)/);
if (!stored || !cookie || !oid || !tenant) return null;
const secret = JSON.parse(decodeURIComponent(cookie[2]));
const payload = JSON.parse(stored);
const base = await crypto.subtle.importKey("raw", bytes(secret.key), "HKDF", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey(
  { name: "HKDF", salt: bytes(payload.nonce), hash: "SHA-256", info: new TextEncoder().encode(clientId) },
  base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, key, bytes(payload.data));
const token = JSON.parse(new TextDecoder().decode(plain));
if (!token.secret || (token.expiresOn && Number(token.expiresOn) * 1000 < Date.now())) return null;
return {
  authorization: "Bearer " + token.secret,
  "x-anchormailbox": "Oid:" + oid + "@" + tenant,
  "x-clientrequestid": crypto.randomUUID().replace(/-/g, ""),
  "x-routingparameter-sessionkey": oid,
  "x-scenario": "OfficeWebIncludedCopilot",
};
"#;

pub struct M365Copilot;

/// A Substrate call. The bearer token is the credential and the host is
/// another origin, so no cookies go with it, as in genkidama37.
fn request(endpoint: &str, args: &Value, variants: bool) -> Request {
    let mut url = format!("{BASE}/{endpoint}?request={}", encode(&args.to_string()));
    if variants {
        url.push_str(&format!("&variants={}", encode(VARIANTS)));
    }
    Request::get(url).with_headers(HEADERS).anonymous()
}

fn list_args(count: u32, cursor: Option<&str>) -> Value {
    let mut args = json!({
        "source": "officeweb",
        "traceId": trace(),
        "threadType": "bizchat",
        "MaxReturnedChatsCount": count,
        "mergeWorkWebChats": true,
        "includeChatsWithHarmfulContentProtectionDisabled": true,
    });
    if let Some(cursor) = cursor {
        args["syncState"] = json!(cursor);
    }
    args
}

/// A fresh trace id for each call, as the app sends: 32 hex digits.
fn trace() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static CALLS: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let call = CALLS.fetch_add(1, Ordering::Relaxed);
    format!("{:016x}{:016x}", nanos as u64, call)
}

fn chats(body: &Value) -> Result<&Vec<Value>, SyncError> {
    body.get("chats")
        .and_then(Value::as_array)
        .ok_or_else(|| SyncError::Shape("the conversation list has no `chats`".to_owned()))
}

impl Service for M365Copilot {
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }

    fn verified(&self) -> bool {
        false
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        chats(&send_json(
            transport,
            &request("GetChats", &list_args(1, None), true),
        )?)?;
        Ok(Account::default())
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let body = send_json(
            transport,
            &request("GetChats", &list_args(PAGE, cursor), true),
        )?;
        let mut page = Page::default();
        for chat in chats(&body)? {
            let id = text_field(chat, "conversationId", "a listed conversation")?;
            let updated = stamp(chat.get("updateTimeUtc"))
                .or_else(|| stamp(chat.get("createTimeUtc")))
                .ok_or_else(|| {
                    SyncError::Shape("a listed conversation has no `updateTimeUtc`".to_owned())
                })?;
            page.items.push(Summary {
                created: stamp(chat.get("createTimeUtc")),
                id: id.to_owned(),
                updated,
                title: None,
            });
        }
        page.next = body
            .get("syncState")
            .and_then(Value::as_str)
            .filter(|next| !next.is_empty() && !page.items.is_empty() && Some(*next) != cursor)
            .map(str::to_owned);
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let args = json!({"conversationId": summary.id, "source": "officeweb", "traceId": trace()});
        let request = request("GetConversation", &args, false);
        let response = super::service::checked(transport.send(&request)?)?;
        let body: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("a conversation was not JSON".to_owned()))?;
        if !body.get("messages").is_some_and(Value::is_array) {
            return Err(SyncError::Shape(
                "a conversation has no `messages`".to_owned(),
            ));
        }
        Ok(response.body.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_carries_its_arguments_as_a_json_query_and_no_cookies() {
        let request = request("GetChats", &list_args(50, Some("state 1")), true);
        assert!(
            request
                .url
                .starts_with("https://substrate.office.com/m365Copilot/GetChats?request=%7B")
        );
        assert!(request.url.contains("%22syncState%22%3A%22state%201%22"));
        assert!(
            request
                .url
                .contains("&variants=feature.EnableLastMessageForGetChats%2C")
        );
        assert!(request.anonymous);
        assert_eq!(request.headers, Some(HEADERS));
        assert!(
            !list_args(1, None)
                .as_object()
                .unwrap()
                .contains_key("syncState")
        );
    }

    #[test]
    fn the_list_needs_chats() {
        assert_eq!(chats(&json!({"chats": [1]})).unwrap().len(), 1);
        assert!(chats(&json!({"value": []})).is_err());
    }
}
