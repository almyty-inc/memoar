//! Grok's attachment files.
//!
//! A response lists the files the person uploaded in
//! `fileAttachmentsMetadata`, each with `fileMetadataId`, `fileName`,
//! `fileMimeType` and `fileUri`, a path under `https://assets.grok.com/`.
//! Sources: Sinity/polylogue `crates/sources/src/grok.rs` (`attachments`),
//! deeplook/grokko `src/grokko/attachments.py` (`collect_attachments`),
//! egroup-labs/kept `extension/platforms/grok.js`.
//!
//! UNVERIFIED: whether assets.grok.com answers a credentialed read from the
//! grok.com page. kept and grokko send the cookie. ConversationExporters
//! (siraht) sends none. A refused read is retried and then given up, never
//! guessed at.

use serde_json::Value;

use crate::account_sync::files::{self, Answer, Fetch, FileRef, Files};
use crate::account_sync::service::{Account, Request, SyncError, Transport};

const ASSETS: &str = "https://assets.grok.com/";

pub(super) struct GrokFiles;

fn text(item: &Value, field: &str) -> Option<String> {
    item.get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// A relative asset path, never a URL, a rooted path or one that climbs.
fn asset_path(item: &Value) -> Option<String> {
    let uri = text(item, "fileUri")?;
    let path = uri.trim_start_matches('/');
    let safe = !path.is_empty()
        && !path.contains("://")
        && !path.contains('?')
        && path.split('/').all(|part| part != ".." && part != ".");
    safe.then(|| path.to_owned())
}

impl Files for GrokFiles {
    fn attachments(&self, conversation: &str, body: &Value) -> Vec<FileRef> {
        let mut out: Vec<FileRef> = Vec::new();
        let responses = body.get("responses").and_then(Value::as_array);
        for response in responses.into_iter().flatten() {
            let items = response
                .get("fileAttachmentsMetadata")
                .and_then(Value::as_array);
            for item in items.into_iter().flatten() {
                let Some(id) = text(item, "fileMetadataId") else {
                    continue;
                };
                if out.iter().any(|known| known.id == id) {
                    continue;
                }
                out.push(FileRef {
                    id,
                    conversation: conversation.to_owned(),
                    name: text(item, "fileName"),
                    media_type: text(item, "fileMimeType"),
                    size: None,
                    path: asset_path(item),
                });
            }
        }
        out
    }

    fn downloadable(&self, file: &FileRef) -> bool {
        file.path.is_some()
    }

    fn download(
        &self,
        transport: &mut dyn Transport,
        _account: &Account,
        file: &FileRef,
    ) -> Result<Fetch, SyncError> {
        let Some(path) = &file.path else {
            return Ok(Fetch::NotFetched(
                "the service names no copy to download".to_owned(),
            ));
        };
        let request = Request::get(format!("{ASSETS}{path}")).binary();
        Ok(match files::send(transport, &request)? {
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
    fn names_each_uploaded_file_once_with_a_safe_asset_path() {
        let body = json!({"responses": [
            {"fileAttachmentsMetadata": [
                {"fileMetadataId": "a", "fileName": "a.pdf", "fileMimeType": "application/pdf",
                 "fileUri": "users/u/a/a.pdf"},
                {"fileMetadataId": "b", "fileUri": "https://elsewhere.invalid/b"},
                {"fileMetadataId": "c", "fileUri": "users/../c"},
                {"fileName": "no id"}
            ]},
            {"fileAttachmentsMetadata": [{"fileMetadataId": "a", "fileUri": "users/u/a/a.pdf"}]},
            {"message": "no files"}
        ]});

        let found = GrokFiles.attachments("conv", &body);

        let paths: Vec<_> = found
            .iter()
            .map(|file| (file.id.as_str(), file.path.as_deref()))
            .collect();
        assert_eq!(
            paths,
            [("a", Some("users/u/a/a.pdf")), ("b", None), ("c", None)]
        );
        assert_eq!(found[0].name.as_deref(), Some("a.pdf"));
        assert_eq!(found[0].media_type.as_deref(), Some("application/pdf"));
        assert!(!GrokFiles.downloadable(&found[1]));
    }
}
