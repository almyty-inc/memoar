//! The file part of a pass.
//!
//! A stored conversation's attachments are listed into the state by the
//! service's own file id. Downloads run after the pass's conversations,
//! through the same paced transport, and each request spends one credit of
//! the same allowance. Conversations come first and files get what they
//! leave, so files never add requests beyond the daily limit. A file is
//! fetched once. A failed one waits longer after each try and is given up
//! after a few. A file that cannot be fetched is recorded as not fetched, and
//! the archive says so instead of guessing its contents.

use chrono::{DateTime, Utc};
use serde_json::Value;

use super::engine::Sink;
use super::files::{Download, Fetch, FileEntry, FileStatus, MAX_FILE_BYTES};
use super::pacing::Budget;
use super::service::{Account, Service, SyncError, Transport};
use super::state::SyncState;

/// The media type to record: the one the download answered with, unless it
/// says nothing specific, then the one the conversation listed, then the one
/// the bytes show. "Nothing specific" covers plain bytes and the multipart
/// type some file hosts echo back from the request that uploaded the file.
fn media_type(answered: Option<&str>, listed: Option<&str>, bytes: &[u8]) -> Option<String> {
    let generic = |value: &str| {
        let value = value.trim().to_ascii_lowercase();
        value.is_empty()
            || value.starts_with("application/octet-stream")
            || value.starts_with("multipart/")
    };
    answered
        .filter(|value| !generic(value))
        .or(listed.filter(|value| !generic(value)))
        .or_else(|| sniffed(bytes))
        .or(answered.filter(|value| !value.trim().starts_with("multipart/")))
        .or(answered.map(|_| "application/octet-stream"))
        .map(str::to_owned)
}

/// The media type the first bytes of a file declare, for the common formats.
fn sniffed(bytes: &[u8]) -> Option<&'static str> {
    const SIGNATURES: &[(&[u8], &str)] = &[
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"%PDF-", "application/pdf"),
    ];
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    SIGNATURES
        .iter()
        .find(|(signature, _)| bytes.starts_with(signature))
        .map(|(_, media)| *media)
}

/// Lists the attachments of one stored conversation into the state.
pub(super) fn register(service: &dyn Service, state: &mut SyncState, id: &str, bytes: &[u8]) {
    let Some(files) = service.files() else {
        return;
    };
    let Ok(body) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    for file in files.attachments(id, &body) {
        let downloadable = files.downloadable(&file);
        let status = if downloadable {
            FileStatus::Pending
        } else {
            FileStatus::NotFetched {
                reason: NO_COPY.to_owned(),
            }
        };
        match state.files.get_mut(&file.id) {
            // Newer rules found a copy for a file an older build could not
            // fetch: it is fetched now.
            Some(entry)
                if downloadable
                    && matches!(&entry.status, FileStatus::NotFetched { reason } if reason == NO_COPY) =>
            {
                *entry = FileEntry { file, status };
            }
            Some(_) => {}
            None => {
                state
                    .files
                    .insert(file.id.clone(), FileEntry { file, status });
            }
        }
    }
}

const NO_COPY: &str = "the service names no copy to download";

/// The attachment rules of this build. Raise it when a service starts finding
/// files it did not, so stored conversations are listed again.
const FILE_RULES: u32 = 1;

/// Lists the attachments of conversations stored before files were, once per
/// version of the attachment rules.
fn index(service: &dyn Service, state: &mut SyncState, sink: &mut dyn Sink) {
    if state.files_indexed && state.files_rules >= FILE_RULES {
        return;
    }
    let ids: Vec<String> = state.known.keys().cloned().collect();
    for id in ids {
        if let Some(bytes) = sink.stored(&id) {
            register(service, state, &id, &bytes);
        }
    }
    // Saved with the next checkpoint: a pass cut short lists them again.
    state.files_indexed = true;
    state.files_rules = FILE_RULES;
}

/// What the file downloads may spend: the credits the conversations left.
pub(super) struct Leftover {
    pub account: Account,
    pub budget: Budget,
}

/// Downloads due files within `left`, and returns how many were kept.
///
/// # Errors
/// What ends the pass: signed out, throttled, or a file that could not be
/// written into the queue.
pub(super) fn download(
    service: &dyn Service,
    transport: &mut dyn Transport,
    state: &mut SyncState,
    sink: &mut dyn Sink,
    left: Leftover,
    now: DateTime<Utc>,
) -> Result<u32, SyncError> {
    let Some(files) = service.files() else {
        return Ok(0);
    };
    index(service, state, sink);
    let Leftover {
        account,
        mut budget,
    } = left;
    let cost = files.cost().max(1);
    let mut due: Vec<String> = state
        .files
        .iter()
        .filter(|(_, entry)| entry.status.due(now))
        .map(|(id, _)| id.clone())
        .collect();
    // Only reorder work already eligible for this pass. A preference cannot
    // manufacture downloads, consume extra credits or reset retry delays.
    if let Some(preferred) = state.preferred_file.take()
        && let Some(index) = due.iter().position(|id| id == &preferred)
    {
        due[..=index].rotate_right(1);
    }
    let mut kept = 0;
    for id in due {
        let Some(entry) = state.files.get(&id).cloned() else {
            continue;
        };
        if entry.file.size.is_some_and(|size| size > MAX_FILE_BYTES) {
            set(state, sink, &id, too_large());
            continue;
        }
        if budget.count < cost {
            break;
        }
        // Charge the attempt, whatever it comes to.
        budget.count -= cost;
        for _ in 0..cost {
            budget.slot += budget.period;
        }
        state.next_slot = Some(budget.slot);
        state.fetched_today += cost;
        let status = match files.download(transport, &account, &entry.file) {
            Ok(Fetch::Fetched {
                bytes,
                content_type,
            }) => {
                if bytes.len() as u64 > MAX_FILE_BYTES {
                    too_large()
                } else {
                    let content_type = media_type(
                        content_type.as_deref(),
                        entry.file.media_type.as_deref(),
                        &bytes,
                    );
                    let download = Download {
                        file: &entry.file,
                        bytes: &bytes,
                        content_type: content_type.as_deref(),
                    };
                    sink.store_file(service.info(), &download)
                        .map_err(SyncError::Store)?;
                    kept += 1;
                    FileStatus::Fetched
                }
            }
            Ok(Fetch::NotFetched(reason)) => FileStatus::NotFetched { reason },
            Ok(Fetch::Retry { pause }) => {
                set(state, sink, &id, entry.status.retried(now));
                if pause {
                    break;
                }
                continue;
            }
            Err(error) if error.skips_one() => entry.status.retried(now),
            Err(error) => {
                sink.checkpoint(state);
                return Err(error);
            }
        };
        set(state, sink, &id, status);
    }
    Ok(kept)
}

fn too_large() -> FileStatus {
    FileStatus::NotFetched {
        reason: format!("larger than {} MiB", MAX_FILE_BYTES / (1024 * 1024)),
    }
}

fn set(state: &mut SyncState, sink: &mut dyn Sink, id: &str, status: FileStatus) {
    if let Some(entry) = state.files.get_mut(id) {
        entry.status = status;
    }
    sink.checkpoint(state);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_listed_media_type_stands_in_for_a_generic_answer() {
        assert_eq!(
            media_type(Some("image/png"), Some("image/jpeg"), b"").as_deref(),
            Some("image/png")
        );
        assert_eq!(
            media_type(
                Some("application/octet-stream"),
                Some("application/pdf"),
                b""
            )
            .as_deref(),
            Some("application/pdf")
        );
        assert_eq!(
            media_type(Some("application/octet-stream"), None, b"").as_deref(),
            Some("application/octet-stream")
        );
        assert_eq!(media_type(None, None, b""), None);
    }

    #[test]
    fn the_bytes_name_the_type_when_the_service_only_echoes_its_upload() {
        // ChatGPT's file host answers with the type of the request that
        // uploaded the file, such as multipart/form-data.
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, b'J', b'F', b'I', b'F'];
        assert_eq!(
            media_type(Some("multipart/form-data"), None, &jpeg).as_deref(),
            Some("image/jpeg")
        );
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        assert_eq!(
            media_type(Some("application/octet-stream"), None, png).as_deref(),
            Some("image/png")
        );
        assert_eq!(
            media_type(None, Some("multipart/form-data"), b"%PDF-1.7").as_deref(),
            Some("application/pdf")
        );
        assert_eq!(
            media_type(Some("multipart/form-data"), None, b"plain words").as_deref(),
            Some("application/octet-stream")
        );
    }
}
