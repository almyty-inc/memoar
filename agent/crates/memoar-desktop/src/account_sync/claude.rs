//! Claude (claude.ai).
//!
//! The site's own UI reads the person's organizations from
//! `/api/organizations`, lists one organization's conversations from
//! `chat_conversations` and opens one with `tree=True` (every branch) and
//! `rendering_mode=messages` (content blocks). The session cookie is all it
//! sends, so no header script is needed.

use serde_json::Value;

use super::service::{
    Account, Page, Request, Service, ServiceInfo, Summary, SyncError, Transport, checked, encode,
    send_json, stamp, text_field,
};

static INFO: ServiceInfo = ServiceInfo {
    id: "claude",
    name: "Claude",
    source: "claude-web",
    file_source: "claude-web-file",
    home: "https://claude.ai/robots.txt",
    sign_in: "https://claude.ai/login",
    verified: true,
};

const BASE: &str = "https://claude.ai/api/organizations";
const PAGE: usize = 50;

#[path = "claude_files.rs"]
mod files;

pub struct Claude;

/// The organization whose chats are read: the first that can chat.
fn organization(body: &Value) -> Result<String, SyncError> {
    let all = body
        .as_array()
        .ok_or_else(|| SyncError::Shape("the organization list is not a list".to_owned()))?;
    let can_chat = |org: &&Value| {
        org.get("capabilities")
            .and_then(Value::as_array)
            .is_none_or(|caps| caps.iter().any(|cap| cap.as_str() == Some("chat")))
    };
    let chosen = all.iter().find(can_chat).or_else(|| all.first());
    match chosen {
        Some(org) => Ok(text_field(org, "uuid", "an organization")?.to_owned()),
        // Signed in to nothing that holds chats reads as no sign-in.
        None => Err(SyncError::SignedOut),
    }
}

/// The list as an array, whether bare or under `data`.
fn listed(body: &Value) -> Result<&Vec<Value>, SyncError> {
    body.as_array()
        .or_else(|| body.get("data").and_then(Value::as_array))
        .ok_or_else(|| SyncError::Shape("the conversation list is not a list".to_owned()))
}

impl Service for Claude {
    fn inventory_first(&self) -> bool {
        true
    }
    fn info(&self) -> &'static ServiceInfo {
        &INFO
    }
    fn files(&self) -> Option<&dyn crate::account_sync::files::Files> {
        Some(&files::ClaudeFiles)
    }

    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError> {
        let response = transport.send(&Request::get(BASE))?;
        // claude.ai answers a missing session with 403 here, not 401.
        if matches!(response.status, 401 | 403) {
            return Err(SyncError::SignedOut);
        }
        let response = checked(response)?;
        let body: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("the organization list was not JSON".to_owned()))?;
        Ok(Account {
            scope: organization(&body)?,
        })
    }

    fn list(
        &self,
        transport: &mut dyn Transport,
        account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError> {
        let offset: usize = cursor.and_then(|at| at.parse().ok()).unwrap_or(0);
        let url = format!(
            "{BASE}/{}/chat_conversations?limit={PAGE}&offset={offset}",
            encode(&account.scope)
        );
        let body = send_json(transport, &Request::get(url))?;
        let items = listed(&body)?;
        let mut page = Page::default();
        for item in items {
            let id = text_field(item, "uuid", "a listed conversation")?;
            let updated = stamp(item.get("updated_at"))
                .or_else(|| stamp(item.get("created_at")))
                .ok_or_else(|| {
                    SyncError::Shape("a listed conversation has no `updated_at`".to_owned())
                })?;
            page.items.push(Summary {
                created: stamp(item.get("created_at")),
                id: id.to_owned(),
                updated,
                title: None,
            });
        }
        page.next = (items.len() >= PAGE).then(|| (offset + items.len()).to_string());
        Ok(page)
    }

    fn fetch(
        &self,
        transport: &mut dyn Transport,
        account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError> {
        let url = format!(
            "{BASE}/{}/chat_conversations/{}?tree=True&rendering_mode=messages&render_all_tools=true",
            encode(&account.scope),
            encode(&summary.id)
        );
        let response = checked(transport.send(&Request::get(url))?)?;
        let body: Value = serde_json::from_str(&response.body)
            .map_err(|_| SyncError::Shape("a conversation was not JSON".to_owned()))?;
        if !body.get("chat_messages").is_some_and(Value::is_array) {
            return Err(SyncError::Shape(
                "a conversation has no `chat_messages`".to_owned(),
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
    fn reads_chats_from_the_organization_that_can_chat() {
        let orgs = json!([
            {"uuid": "api-only", "capabilities": ["api"]},
            {"uuid": "chats", "capabilities": ["chat", "claude_pro"]}
        ]);
        assert_eq!(organization(&orgs).unwrap(), "chats");
        assert_eq!(organization(&json!([{"uuid": "only"}])).unwrap(), "only");
        assert_eq!(organization(&json!([])), Err(SyncError::SignedOut));
        assert!(matches!(organization(&json!({})), Err(SyncError::Shape(_))));
    }

    #[test]
    fn takes_the_list_bare_or_wrapped() {
        assert_eq!(listed(&json!([1])).unwrap().len(), 1);
        assert_eq!(listed(&json!({"data": [1, 2]})).unwrap().len(), 2);
        assert!(listed(&json!({"items": []})).is_err());
    }
}
