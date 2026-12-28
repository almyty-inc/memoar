//! Claude's attachment files.
//!
//! A message lists them in `files_v2` and `files`, by `file_uuid`, with asset
//! objects whose `url` is a same-origin path: `original_asset` is the file as
//! uploaded, `document_asset` a PDF rendering, `preview_asset` a large image.
//! The first one present is fetched. A thumbnail is never taken for the file.
//! A files-API blob lists no asset and is read from the organization's
//! contents path. An attachment with `extracted_content` is text already in
//! the conversation and is skipped.

use serde_json::Value;

use crate::account_sync::files::{self, Answer, Fetch, FileRef, Files};
use crate::account_sync::service::{Account, Request, SyncError, Transport};

const ORIGIN: &str = "https://claude.ai";
/// The assets that are the file itself, best first.
const ASSETS: [&str; 3] = ["original_asset", "document_asset", "preview_asset"];
/// Stands for the organization contents path until the account is known.
const ORG_CONTENTS: &str = "org:contents";

pub(super) struct ClaudeFiles;

fn text(item: &Value, field: &str) -> Option<String> {
    item.get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// The path of the best asset, only ever one on claude.ai's own API.
fn asset(item: &Value) -> Option<String> {
    ASSETS.iter().find_map(|name| {
        item.get(*name)
            .and_then(|asset| asset.get("url"))
            .and_then(Value::as_str)
            .filter(|url| url.starts_with("/api/"))
            .map(str::to_owned)
    })
}

/// A file from Claude's files API names no asset. Its bytes sit at the same
/// organization path the site uses as `original_asset` for uploaded images,
/// `/api/organizations/<org>/files/<file_uuid>/contents`. A blob with a
/// `path` lives in the code sandbox and has no copy there.
fn files_api(item: &Value) -> Option<String> {
    let blob = item.get("file_kind").and_then(Value::as_str) == Some("blob");
    (blob && item.get("path").is_none()).then(|| ORG_CONTENTS.to_owned())
}

/// The request path for a file, with the organization filled in.
fn path(file: &FileRef, account: &Account) -> Option<String> {
    match file.path.as_deref() {
        Some(ORG_CONTENTS) => Some(format!(
            "/api/organizations/{}/files/{}/contents",
            account.scope, file.id
        )),
        other => other.map(str::to_owned),
    }
}
impl Files for ClaudeFiles {
    fn attachments(&self, conversation: &str, body: &Value) -> Vec<FileRef> {
        let mut out: Vec<FileRef> = Vec::new();
        let messages = body.get("chat_messages").and_then(Value::as_array);
        for message in messages.into_iter().flatten() {
            for list in ["files_v2", "files"] {
                let items = message.get(list).and_then(Value::as_array);
                for item in items.into_iter().flatten() {
                    if item.get("extracted_content").is_some_and(|v| !v.is_null()) {
                        continue;
                    }
                    let Some(id) = text(item, "file_uuid").or_else(|| text(item, "uuid")) else {
                        continue;
                    };
                    if out.iter().any(|known| known.id == id) {
                        continue;
                    }
                    out.push(FileRef {
                        id,
                        conversation: conversation.to_owned(),
                        name: text(item, "file_name"),
                        media_type: text(item, "mime_type"),
                        size: item.get("size_bytes").and_then(Value::as_u64),
                        path: asset(item).or_else(|| files_api(item)),
                    });
                }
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
        account: &Account,
        file: &FileRef,
    ) -> Result<Fetch, SyncError> {
        let Some(path) = path(file, account) else {
            return Ok(Fetch::NotFetched(
                "the service names no copy to download".to_owned(),
            ));
        };
        let request = Request::get(format!("{ORIGIN}{path}")).binary();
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
    fn takes_the_original_then_the_pdf_then_the_preview_never_the_thumbnail() {
        let url = |kind: &str| json!({"url": format!("/api/org/files/f/{kind}")});
        let body = json!({"chat_messages": [{
            "files_v2": [
                {"file_uuid": "a", "file_name": "a.pdf", "size_bytes": 10,
                 "original_asset": url("contents"), "document_asset": url("document_pdf"),
                 "thumbnail_asset": url("thumbnail")},
                {"file_uuid": "b", "document_asset": url("document_pdf"),
                 "preview_asset": url("preview")},
                {"file_uuid": "c", "preview_asset": url("preview"),
                 "thumbnail_asset": url("thumbnail")},
                {"file_uuid": "d", "thumbnail_asset": url("thumbnail")},
                {"file_uuid": "e", "original_asset": {"url": "https://elsewhere.invalid/x"}}
            ],
            "files": [{"file_uuid": "a"}, {"file_uuid": "t", "extracted_content": "text"}]
        }]});

        let found = ClaudeFiles.attachments("conv", &body);

        let paths: Vec<_> = found
            .iter()
            .map(|file| (file.id.as_str(), file.path.as_deref()))
            .collect();
        assert_eq!(
            paths,
            [
                ("a", Some("/api/org/files/f/contents")),
                ("b", Some("/api/org/files/f/document_pdf")),
                ("c", Some("/api/org/files/f/preview")),
                ("d", None),
                ("e", None),
            ]
        );
        assert_eq!(found[0].name.as_deref(), Some("a.pdf"));
        assert_eq!(found[0].size, Some(10));
        assert_eq!(found[0].conversation, "conv");
        assert!(!ClaudeFiles.downloadable(&found[3]));
    }

    #[test]
    fn a_files_api_blob_is_read_from_the_organization_contents_path() {
        let body = json!({"chat_messages": [{
            "files": [
                {"file_uuid": "blob-1", "file_kind": "blob", "download_source": "files-api",
                 "file_name": "notes.txt", "size_bytes": 7},
                {"file_uuid": "sandbox", "file_kind": "blob", "path": "/mnt/user-data/x"}
            ]
        }]});

        let found = ClaudeFiles.attachments("conv", &body);

        assert_eq!(found[0].path.as_deref(), Some(ORG_CONTENTS));
        assert!(ClaudeFiles.downloadable(&found[0]));
        assert_eq!(
            path(
                &found[0],
                &Account {
                    scope: "org-9".to_owned()
                }
            )
            .as_deref(),
            Some("/api/organizations/org-9/files/blob-1/contents")
        );
        assert_eq!(found[1].path, None);
    }
}
