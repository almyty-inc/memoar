//! Kimi's attachment files.
//!
//! A message holds each file as a block, `{"file": {"id", "meta": {"name",
//! "contentType", "sizeBytes"}, "blob": {"signUrl"}}}`. The signed link
//! expires, so a download first asks `FileService/GetFile` for a fresh one,
//! which answers `{"file": {"blob": {"signUrl"}}}` or the same object without
//! the `file` wrapper, then reads that link without cookies (micooz/
//! kimi-chat-exporter `lib/job-engine.js` `refreshUrl`, `lib/pipeline.js`
//! `enrichChatFiles`). Only https links are followed.

use serde_json::{Value, json};

use super::rpc;
use crate::account_sync::files::{self, Answer, Fetch, FileRef, Files};
use crate::account_sync::service::{Account, Request, SyncError, Transport};

const GET_FILE: &str = "kimi.gateway.chat.v1.FileService/GetFile";

pub(super) struct KimiFiles;

fn text(item: &Value, pointer: &str) -> Option<String> {
    item.pointer(pointer)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// A file id that is safe as a file name.
fn safe(id: &str) -> bool {
    !id.is_empty()
        && !id.starts_with('.')
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn sign_url(body: &Value) -> Option<&str> {
    body.pointer("/file/blob/signUrl")
        .or_else(|| body.pointer("/blob/signUrl"))
        .and_then(Value::as_str)
        .filter(|url| url.starts_with("https://"))
}

impl Files for KimiFiles {
    fn attachments(&self, conversation: &str, body: &Value) -> Vec<FileRef> {
        let mut out: Vec<FileRef> = Vec::new();
        let messages = body.get("messages").and_then(Value::as_array);
        for message in messages.into_iter().flatten() {
            let blocks = message.get("blocks").and_then(Value::as_array);
            for file in blocks.into_iter().flatten().filter_map(|b| b.get("file")) {
                let Some(id) = text(file, "/id").filter(|id| safe(id)) else {
                    continue;
                };
                if out.iter().any(|known| known.id == id) {
                    continue;
                }
                // int64 values arrive as strings.
                let size = file.pointer("/meta/sizeBytes").and_then(|size| {
                    size.as_u64()
                        .or_else(|| size.as_str().and_then(|text| text.parse().ok()))
                });
                out.push(FileRef {
                    id,
                    conversation: conversation.to_owned(),
                    name: text(file, "/meta/name"),
                    media_type: text(file, "/meta/contentType"),
                    size,
                    path: None,
                });
            }
        }
        out
    }

    /// The fresh link and the file.
    fn cost(&self) -> u32 {
        2
    }

    fn download(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        file: &FileRef,
    ) -> Result<Fetch, SyncError> {
        let response = match files::send(transport, &rpc(GET_FILE, &json!({"fileId": file.id})))? {
            Answer::Ok(response) => response,
            Answer::Done(fetch) => return Ok(fetch),
        };
        let Ok(body) = serde_json::from_str::<Value>(&response.body) else {
            return Ok(Fetch::Retry { pause: false });
        };
        let Some(link) = sign_url(&body) else {
            return Ok(Fetch::NotFetched("Kimi gave no download link".to_owned()));
        };
        let Ok(answer) = transport.send(&Request::get(link).binary().anonymous()) else {
            return Ok(Fetch::Retry { pause: true });
        };
        // A cross-origin read the file host does not allow never gets an answer.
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

    #[test]
    fn lists_file_blocks_once_with_their_meta() {
        let body = json!({"messages": [
            {"blocks": [
                {"id": "b1", "text": {"content": "see the file"}},
                {"id": "b2", "file": {"id": "f1", "meta": {"name": "a.pdf",
                    "contentType": "application/pdf", "sizeBytes": "1234"}}}
            ]},
            {"blocks": [{"file": {"id": "f1"}}, {"file": {"id": "../x"}}, {"file": {}}]}
        ]});
        let found = KimiFiles.attachments("chat", &body);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "f1");
        assert_eq!(found[0].size, Some(1234));
        assert_eq!(found[0].media_type.as_deref(), Some("application/pdf"));
    }

    #[test]
    fn takes_the_signed_link_wrapped_or_bare_and_only_over_https() {
        let wrapped = json!({"file": {"blob": {"signUrl": "https://files.invalid/a"}}});
        let bare = json!({"blob": {"signUrl": "https://files.invalid/b"}});
        let plain = json!({"blob": {"signUrl": "sandbox:///c"}});
        assert_eq!(sign_url(&wrapped), Some("https://files.invalid/a"));
        assert_eq!(sign_url(&bare), Some("https://files.invalid/b"));
        assert_eq!(sign_url(&plain), None);
    }
}
