//! Qwen's attachment files.
//!
//! A user message lists them in `files`, each with a `url` on
//! `cdn.qwenlm.ai` whose `key` query is a signature that does not expire and
//! needs no session (ai-chat-exporter `docs/platforms-qwen.md` section 5).
//! The link is read without cookies. UNVERIFIED: whether the CDN lets the web
//! view read it. A host that refuses is recorded as not fetched, as for
//! ChatGPT. Files uploaded in 2025 can come without an id, and are keyed by
//! their link's path instead.

use serde_json::Value;

use crate::account_sync::files::{self, Answer, Fetch, FileRef, Files};
use crate::account_sync::service::{Account, Request, SyncError, Transport};

const CDN: &str = "https://cdn.qwenlm.ai/";

pub(super) struct QwenFiles;

fn text(item: &Value, field: &str) -> Option<String> {
    item.get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// An id that is safe as a file name: the service's own, else the last part
/// of the link's path, which is a uuid and its extension.
fn file_id(item: &Value, url: &str) -> Option<String> {
    let id = text(item, "id").or_else(|| {
        let path = url.split('?').next()?;
        path.rsplit('/').next().map(str::to_owned)
    })?;
    let safe = !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        && !id.starts_with('.');
    safe.then_some(id)
}

impl Files for QwenFiles {
    fn attachments(&self, conversation: &str, body: &Value) -> Vec<FileRef> {
        let mut out: Vec<FileRef> = Vec::new();
        let messages = body
            .pointer("/data/chat/history/messages")
            .and_then(Value::as_object);
        for message in messages.into_iter().flat_map(|all| all.values()) {
            let listed = message.get("files").and_then(Value::as_array);
            for item in listed.into_iter().flatten() {
                let Some(url) = text(item, "url").filter(|url| url.starts_with(CDN)) else {
                    continue;
                };
                let Some(id) = file_id(item, &url) else {
                    continue;
                };
                if out.iter().any(|known| known.id == id) {
                    continue;
                }
                out.push(FileRef {
                    id,
                    conversation: conversation.to_owned(),
                    name: text(item, "name"),
                    media_type: text(item, "file_type"),
                    size: item.get("size").and_then(Value::as_u64),
                    path: Some(url),
                });
            }
        }
        out
    }

    fn downloadable(&self, file: &FileRef) -> bool {
        file.path.as_deref().is_some_and(|url| url.starts_with(CDN))
    }

    fn download(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        file: &FileRef,
    ) -> Result<Fetch, SyncError> {
        let Some(url) = file.path.as_deref().filter(|url| url.starts_with(CDN)) else {
            return Ok(Fetch::NotFetched(
                "the service names no copy to download".to_owned(),
            ));
        };
        let Ok(answer) = transport.send(&Request::get(url).binary().anonymous()) else {
            return Ok(Fetch::Retry { pause: true });
        };
        // A cross-origin read the CDN does not allow never gets an answer.
        if answer.status == 0 {
            return Ok(Fetch::NotFetched(
                "the file host did not let the web view read it".to_owned(),
            ));
        }
        Ok(match files::classify(answer)? {
            Answer::Ok(response) => files::fetched(&response),
            Answer::Done(fetch) => fetch,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lists_cdn_files_by_id_or_by_their_link() {
        let body = json!({"data": {"chat": {"history": {"messages": {
            "m1": {"files": [
                {"id": "f-1", "name": "notes.txt", "file_type": "text/plain", "size": 40,
                 "url": "https://cdn.qwenlm.ai/u/0a1b.txt?key=sig"},
                {"id": null, "url": "https://cdn.qwenlm.ai/u/9f8e.png?key=sig"},
                {"id": "f-1", "url": "https://cdn.qwenlm.ai/u/0a1b.txt?key=sig"},
                {"id": "elsewhere", "url": "https://example.invalid/x"},
                {"id": "../up", "url": "https://cdn.qwenlm.ai/u/x?key=sig"}
            ]},
            "m2": {"role": "assistant"}
        }}}}});
        let found = QwenFiles.attachments("chat", &body);
        let ids: Vec<_> = found.iter().map(|file| file.id.as_str()).collect();
        assert_eq!(ids, ["f-1", "9f8e.png"]);
        assert_eq!(found[0].name.as_deref(), Some("notes.txt"));
        assert_eq!(found[0].media_type.as_deref(), Some("text/plain"));
        assert_eq!(found[0].size, Some(40));
        assert!(QwenFiles.downloadable(&found[1]));
    }
}
