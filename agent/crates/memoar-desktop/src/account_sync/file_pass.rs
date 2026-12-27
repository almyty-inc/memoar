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
/// only says "bytes", then the one the conversation listed.
fn media_type(answered: Option<&str>, listed: Option<&str>) -> Option<String> {
    let generic =
        |value: &str| value.trim().is_empty() || value.starts_with("application/octet-stream");
    answered
        .filter(|value| !generic(value))
        .or(listed.filter(|value| !generic(value)))
        .or(answered)
        .map(str::to_owned)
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
        let status = if files.downloadable(&file) {
            FileStatus::Pending
        } else {
            FileStatus::NotFetched {
                reason: "the service names no copy to download".to_owned(),
            }
        };
        state
            .files
            .entry(file.id.clone())
            .or_insert(FileEntry { file, status });
    }
}

/// Lists, once, the attachments of conversations stored before files were.
fn index(service: &dyn Service, state: &mut SyncState, sink: &mut dyn Sink) {
    if state.files_indexed {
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
    let due: Vec<String> = state
        .files
        .iter()
        .filter(|(_, entry)| entry.status.due(now))
        .map(|(id, _)| id.clone())
        .collect();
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
                    let content_type =
                        media_type(content_type.as_deref(), entry.file.media_type.as_deref());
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
            media_type(Some("image/png"), Some("image/jpeg")).as_deref(),
            Some("image/png")
        );
        assert_eq!(
            media_type(Some("application/octet-stream"), Some("application/pdf")).as_deref(),
            Some("application/pdf")
        );
        assert_eq!(
            media_type(Some("application/octet-stream"), None).as_deref(),
            Some("application/octet-stream")
        );
        assert_eq!(media_type(None, None), None);
    }
}
