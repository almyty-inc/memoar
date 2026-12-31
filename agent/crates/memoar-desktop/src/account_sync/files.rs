//! Attachment files: the images, PDFs and documents a conversation names,
//! where each one stands, and how a service downloads one. The pass that
//! downloads them is [`super::file_pass`].

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::service::{Account, Request, Response, SyncError, Transport};
use super::state::SyncState;

/// The largest file kept. A larger one is recorded as not fetched.
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// Tries before a failing file is given up.
const MAX_TRIES: u32 = 5;

/// One attachment as a conversation names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    /// The service's own file id, which names the stored file.
    pub id: String,
    pub conversation: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// A same-origin path to download from, for a service that names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// Where one file stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileStatus {
    #[default]
    Pending,
    Fetched,
    /// Tried and failed. Tried again from `retry_at`.
    Failed {
        tries: u32,
        retry_at: DateTime<Utc>,
    },
    /// Never kept, for the reason given. Not tried again.
    NotFetched {
        reason: String,
    },
}

impl FileStatus {
    pub(super) fn due(&self, now: DateTime<Utc>) -> bool {
        match self {
            Self::Pending => true,
            Self::Failed { retry_at, .. } => now >= *retry_at,
            Self::Fetched | Self::NotFetched { .. } => false,
        }
    }

    /// The status after one more failed try: an hour's wait, doubled for each
    /// try before it, until the file is given up.
    pub(super) fn retried(&self, now: DateTime<Utc>) -> Self {
        let tries = match self {
            Self::Failed { tries, .. } => tries + 1,
            _ => 1,
        };
        if tries >= MAX_TRIES {
            return Self::NotFetched {
                reason: format!("failed {tries} times"),
            };
        }
        Self::Failed {
            tries,
            retry_at: now + chrono::Duration::hours(1 << (tries - 1)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileEntry {
    #[serde(flatten)]
    pub file: FileRef,
    #[serde(default)]
    pub status: FileStatus,
}

/// How many files one service knows, has fetched, and could not fetch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FileCounts {
    pub known: usize,
    pub fetched: usize,
    pub failed: usize,
    pub retrying: usize,
    pub pending: usize,
}

impl SyncState {
    #[must_use]
    pub fn file_counts(&self) -> FileCounts {
        let mut counts = FileCounts {
            known: self.files.len(),
            ..FileCounts::default()
        };
        for entry in self.files.values() {
            match entry.status {
                FileStatus::Fetched => counts.fetched += 1,
                FileStatus::Failed { .. } => {
                    counts.failed += 1;
                    counts.retrying += 1;
                }
                FileStatus::NotFetched { .. } => counts.failed += 1,
                FileStatus::Pending => counts.pending += 1,
            }
        }
        counts
    }
}

/// What one download came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fetch {
    Fetched {
        bytes: Vec<u8>,
        content_type: Option<String>,
    },
    /// Never kept, for the reason given.
    NotFetched(String),
    /// Worth another try later. `pause` also ends this pass's downloads.
    Retry { pause: bool },
}

/// One fetched file handed to the sink.
pub struct Download<'a> {
    pub file: &'a FileRef,
    pub bytes: &'a [u8],
    pub content_type: Option<&'a str>,
}

/// How a service's attachments are listed and downloaded.
pub trait Files: Send + Sync {
    /// The attachments one stored conversation names.
    fn attachments(&self, conversation: &str, body: &Value) -> Vec<FileRef>;

    /// Whether `file` names something to download at all.
    fn downloadable(&self, _file: &FileRef) -> bool {
        true
    }

    /// Requests one download takes, each charged to the allowance.
    fn cost(&self) -> u32 {
        1
    }

    /// Downloads one file.
    ///
    /// # Errors
    /// Only what ends the whole pass: a signed-out session or a throttle.
    fn download(
        &self,
        transport: &mut dyn Transport,
        account: &Account,
        file: &FileRef,
    ) -> Result<Fetch, SyncError>;
}

/// A file request's answer, or what it already came to.
pub enum Answer {
    Ok(Response),
    Done(Fetch),
}

/// Sends one file request. A request that never got an answer is retried on
/// a later pass rather than failing this one.
///
/// # Errors
/// As [`classify`].
pub fn send(transport: &mut dyn Transport, request: &Request) -> Result<Answer, SyncError> {
    match transport.send(request) {
        Ok(response) => classify(response),
        Err(_) => Ok(Answer::Done(Fetch::Retry { pause: true })),
    }
}

/// Reads a file request's status.
///
/// # Errors
/// 401 as signed out and 429 as throttled, which end the pass.
pub fn classify(response: Response) -> Result<Answer, SyncError> {
    Ok(match response.status {
        200..=299 => Answer::Ok(response),
        401 => return Err(SyncError::SignedOut),
        429 => {
            return Err(SyncError::Throttled {
                retry_after: response.retry_after.map(std::time::Duration::from_secs),
            });
        }
        404 | 410 => Answer::Done(Fetch::NotFetched("the service no longer has it".to_owned())),
        // A refusal can be a limit as well as a missing file: stop for now.
        0 | 403 | 500..=599 => Answer::Done(Fetch::Retry { pause: true }),
        _ => Answer::Done(Fetch::Retry { pause: false }),
    })
}

/// The bytes of a binary answer.
#[must_use]
pub fn fetched(response: &Response) -> Fetch {
    match response.bytes() {
        Ok(bytes) => Fetch::Fetched {
            bytes,
            content_type: response.content_type.clone(),
        },
        Err(_) => Fetch::Retry { pause: false },
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn a_failing_file_waits_longer_each_time_and_is_given_up() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap();
        let mut status = FileStatus::Pending;
        let mut waits = Vec::new();
        for _ in 0..MAX_TRIES - 1 {
            status = status.retried(now);
            let FileStatus::Failed { retry_at, .. } = status else {
                panic!("expected a retry, got {status:?}");
            };
            assert!(!status.due(now));
            assert!(status.due(retry_at));
            waits.push((retry_at - now).num_hours());
        }
        assert_eq!(waits, [1, 2, 4, 8]);
        assert!(matches!(status.retried(now), FileStatus::NotFetched { .. }));
    }
}
