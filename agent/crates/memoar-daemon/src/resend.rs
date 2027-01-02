//! When a large file that is already in the archive goes up again.
//!
//! Every change gives a file a new hash, and a new hash is uploaded whole. A
//! live coding session of 126 MB grew between turns all day and went up 52
//! times on one machine, 6.5 GB in a day, enough to choke a home uplink.
//! Such a file waits until it has been quiet for a while, or until its last
//! upload is old enough that the archive would otherwise fall behind.

use chrono::{DateTime, Utc};
use rusqlite::OptionalExtension;
use std::fs::Metadata;
use std::path::Path;
use std::time::{Duration, SystemTime};

use crate::error::DaemonError;
use crate::queue::OfflineQueue;

/// Smaller files go up on every change: they cost little and stay fresh.
const RESEND_MIN_BYTES: u64 = 1024 * 1024;
/// How long a large file must be unchanged before its new state goes up.
const QUIET: Duration = Duration::from_secs(10 * 60);
/// The longest a changing large file waits after its last upload.
const MAX_STALE: Duration = Duration::from_secs(60 * 60);

impl OfflineQueue {
    /// Whether a changed file should wait instead of being queued now. Only a
    /// large file with an earlier upload waits. The first capture of a file
    /// is never held back.
    pub(crate) fn resend_deferred(
        &self,
        path: &Path,
        metadata: &Metadata,
        now: SystemTime,
    ) -> Result<bool, DaemonError> {
        if metadata.len() < RESEND_MIN_BYTES {
            return Ok(false);
        }
        let last: Option<String> = self
            .connection
            .query_row(
                "SELECT max(synced_at) FROM artifacts
                 WHERE source_path = ?1 AND status = 'synced' AND synced_at IS NOT NULL",
                [crate::source_key::source_key(path)],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let Some(last) = last.and_then(|at| DateTime::parse_from_rfc3339(&at).ok()) else {
            return Ok(false);
        };
        let since_upload = age(now, SystemTime::from(last.with_timezone(&Utc)));
        let since_change = age(now, metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH));
        Ok(since_change < QUIET && since_upload < MAX_STALE)
    }
}

fn age(now: SystemTime, then: SystemTime) -> Duration {
    now.duration_since(then).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn synced(size: usize) -> (tempfile::TempDir, OfflineQueue, std::path::PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite3")).unwrap();
        let path = tmp.path().join("session.jsonl");
        fs::write(&path, "{}\n".repeat(size / 3 + 1)).unwrap();
        let row = queue.enqueue("claude-code", &path).unwrap();
        queue.mark_synced(&row.sha256, &row.source_path).unwrap();
        (tmp, queue, path)
    }

    fn deferred(queue: &OfflineQueue, path: &Path, later: Duration) -> bool {
        let metadata = fs::metadata(path).unwrap();
        queue
            .resend_deferred(path, &metadata, SystemTime::now() + later)
            .unwrap()
    }

    #[test]
    fn a_large_file_that_keeps_changing_waits_until_it_is_quiet() {
        let (_tmp, queue, path) = synced(2 * 1024 * 1024);
        assert!(deferred(&queue, &path, Duration::ZERO));
        assert!(deferred(&queue, &path, Duration::from_secs(9 * 60)));
        assert!(!deferred(&queue, &path, QUIET + Duration::from_secs(1)));
    }

    #[test]
    fn a_large_file_goes_up_once_its_last_upload_is_an_hour_old() {
        let (_tmp, queue, path) = synced(2 * 1024 * 1024);
        let old = (Utc::now() - chrono::Duration::minutes(61)).to_rfc3339();
        queue
            .connection
            .execute("UPDATE artifacts SET synced_at = ?1", [old])
            .unwrap();
        assert!(!deferred(&queue, &path, Duration::ZERO));
    }

    #[test]
    fn small_files_and_first_captures_never_wait() {
        let (_tmp, queue, path) = synced(10 * 1024);
        assert!(!deferred(&queue, &path, Duration::ZERO));
        let tmp = tempfile::tempdir().unwrap();
        let fresh = OfflineQueue::open(&tmp.path().join("queue.sqlite3")).unwrap();
        let large = tmp.path().join("new.jsonl");
        fs::write(&large, "{}\n".repeat(1024 * 1024)).unwrap();
        assert!(!deferred(&fresh, &large, Duration::ZERO));
    }
}
