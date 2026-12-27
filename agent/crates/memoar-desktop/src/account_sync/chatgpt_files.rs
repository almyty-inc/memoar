//! ChatGPT's attachment files.
//!
//! A message lists them in `metadata.attachments`, by a `file-...` id, with
//! the name, size and media type it was uploaded with. The site downloads one
//! in two steps: `files/download/<id>` with the bearer header answers JSON
//! with a signed `download_url`, often on another origin, and that URL is then
//! read as is. The second request carries no bearer header, and no cookies
//! when it leaves chatgpt.com, since its signature is the credential. A file
//! host that refuses the web view is recorded as not fetched.

use serde_json::Value;

use super::{BASE, request};
use crate::account_sync::files::{self, Answer, Fetch, FileRef, Files};
use crate::account_sync::service::{Account, Request, SyncError, Transport, encode};

const ORIGIN: &str = "https://chatgpt.com";

pub(super) struct ChatgptFiles;

fn text(item: &Value, field: &str) -> Option<String> {
    item.get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// The signed link as a request: same-origin links keep the session's
/// cookies, links elsewhere go without. Anything but https is not followed.
fn signed(link: &str) -> Option<Request> {
    if link.starts_with('/') && !link.starts_with("//") {
        return Some(Request::get(format!("{ORIGIN}{link}")).binary());
    }
    if link.starts_with(&format!("{ORIGIN}/")) {
        return Some(Request::get(link).binary());
    }
    link.starts_with("https://")
        .then(|| Request::get(link).binary().anonymous())
}

impl Files for ChatgptFiles {
    fn attachments(&self, conversation: &str, body: &Value) -> Vec<FileRef> {
        let mut out: Vec<FileRef> = Vec::new();
        let nodes = body.get("mapping").and_then(Value::as_object);
        for node in nodes.into_iter().flat_map(|mapping| mapping.values()) {
            let listed = node
                .pointer("/message/metadata/attachments")
                .and_then(Value::as_array);
            for item in listed.into_iter().flatten() {
                let Some(id) = text(item, "id") else {
                    continue;
                };
                if out.iter().any(|known| known.id == id) {
                    continue;
                }
                out.push(FileRef {
                    id,
                    conversation: conversation.to_owned(),
                    name: text(item, "name"),
                    media_type: text(item, "mime_type"),
                    size: item.get("size").and_then(Value::as_u64),
                    path: None,
                });
            }
        }
        out
    }

    /// The link request and the file request.
    fn cost(&self) -> u32 {
        2
    }

    fn download(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        file: &FileRef,
    ) -> Result<Fetch, SyncError> {
        let url = format!(
            "{BASE}/files/download/{}?conversation_id={}&inline=false",
            encode(&file.id),
            encode(&file.conversation)
        );
        let response = match files::send(transport, &request(url))? {
            Answer::Ok(response) => response,
            Answer::Done(fetch) => return Ok(fetch),
        };
        let Ok(body) = serde_json::from_str::<Value>(&response.body) else {
            return Ok(Fetch::Retry { pause: false });
        };
        let Some(link) = body.get("download_url").and_then(Value::as_str) else {
            return Ok(Fetch::NotFetched(
                "ChatGPT gave no download link".to_owned(),
            ));
        };
        let Some(second) = signed(link) else {
            return Ok(Fetch::NotFetched(
                "ChatGPT gave a download link memoar does not follow".to_owned(),
            ));
        };
        let Ok(answer) = transport.send(&second) else {
            return Ok(Fetch::Retry { pause: true });
        };
        // A cross-origin read the file host does not allow never gets an
        // answer: status 0. That is recorded, not retried or guessed at.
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
