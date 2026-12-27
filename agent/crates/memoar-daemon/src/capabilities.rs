//! What the archive accepts on `PUT /ingest/artifacts/{sha256}` beyond a
//! whole uncompressed file, as `GET /capabilities` reports it.
//!
//! An archive that predates the `ingest` object, or that cannot be asked,
//! gets what every archive has always accepted: a whole uncompressed file no
//! larger than `MAX_ARTIFACT_BYTES`.

use serde::Deserialize;

use crate::error::DaemonError;
use crate::queue::OfflineQueue;
use crate::transport::MAX_ARTIFACT_BYTES;

/// The largest uncompressed body sent without zstd: 448 MiB, a little under
/// the 450 MiB `UPLOAD_TIMEOUT` covers at the slowest tolerated uplink. A
/// test in `limits.rs` holds it to that.
pub(crate) const UNCOMPRESSED_WINDOW_BYTES: u64 = 448 * 1024 * 1024;

/// Where the queue keeps the JSONL ceiling the last sync learned.
const CEILING_KEY: &str = "ingest_jsonl_ceiling";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IngestCapabilities {
    pub zstd: bool,
    pub append: bool,
    pub attachments: bool,
    pub max_artifact_bytes: u64,
}

impl Default for IngestCapabilities {
    fn default() -> Self {
        Self {
            zstd: false,
            append: false,
            attachments: false,
            max_artifact_bytes: MAX_ARTIFACT_BYTES,
        }
    }
}

impl IngestCapabilities {
    /// Reads the `ingest` object of a `GET /capabilities` document. A document
    /// without one, or one that is not JSON, means the defaults.
    #[must_use]
    pub fn from_document(body: &str) -> Self {
        #[derive(Deserialize)]
        struct Document {
            ingest: Option<IngestCapabilities>,
        }
        serde_json::from_str::<Document>(body)
            .ok()
            .and_then(|document| document.ingest)
            .unwrap_or_default()
    }

    /// How large a Claude Code or Codex JSONL transcript may be, when the
    /// archive takes more than `MAX_ARTIFACT_BYTES`. `None` keeps today's
    /// limits.
    ///
    /// Without zstd the body goes up as it is, so the ceiling stays inside
    /// what `UPLOAD_TIMEOUT` covers at the slowest tolerated uplink. With zstd
    /// a transcript shrinks several times over on the wire, and the archive's
    /// own maximum is the ceiling.
    #[must_use]
    pub fn jsonl_ceiling(&self) -> Option<u64> {
        if self.max_artifact_bytes <= MAX_ARTIFACT_BYTES {
            return None;
        }
        Some(if self.zstd {
            self.max_artifact_bytes
        } else {
            self.max_artifact_bytes.min(UNCOMPRESSED_WINDOW_BYTES)
        })
    }
}

impl OfflineQueue {
    /// Remembers the JSONL ceiling a sync learned, so the next capture, which
    /// runs before that sync asks again, admits transcripts up to it.
    pub(crate) fn record_ingest_ceiling(&self, ceiling: Option<u64>) -> Result<(), DaemonError> {
        if self.ingest_ceiling.get() == ceiling {
            return Ok(());
        }
        match ceiling {
            Some(bytes) => self.set_metadata(CEILING_KEY, &bytes.to_string())?,
            None => {
                self.connection
                    .execute("DELETE FROM metadata WHERE key = ?1", [CEILING_KEY])?;
            }
        }
        self.ingest_ceiling.set(ceiling);
        Ok(())
    }

    /// The JSONL ceiling the last sync learned, if the archive reported one.
    pub(crate) fn ingest_ceiling(&self) -> Option<u64> {
        self.ingest_ceiling.get()
    }

    pub(crate) fn stored_ingest_ceiling(&self) -> Result<Option<u64>, DaemonError> {
        Ok(self
            .metadata(CEILING_KEY)?
            .and_then(|value| value.parse().ok()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_without_ingest_means_todays_upload() {
        let parsed = IngestCapabilities::from_document(r#"{"contractVersion":"1.0.0"}"#);
        assert_eq!(parsed, IngestCapabilities::default());
        assert_eq!(parsed.max_artifact_bytes, MAX_ARTIFACT_BYTES);
        assert_eq!(IngestCapabilities::from_document("<html>"), parsed);
        assert_eq!(parsed.jsonl_ceiling(), None);
    }

    #[test]
    fn the_ingest_object_is_read() {
        let parsed = IngestCapabilities::from_document(
            r#"{"ingest":{"zstd":true,"append":true,"attachments":false,"maxArtifactBytes":1073741824}}"#,
        );
        assert!(parsed.zstd && parsed.append && !parsed.attachments);
        assert_eq!(parsed.max_artifact_bytes, 1 << 30);
    }

    #[test]
    fn a_larger_archive_raises_the_jsonl_ceiling_within_the_upload_window() {
        let large = IngestCapabilities {
            max_artifact_bytes: 1 << 30,
            ..IngestCapabilities::default()
        };
        assert_eq!(UNCOMPRESSED_WINDOW_BYTES, 448 * 1024 * 1024);
        assert_eq!(large.jsonl_ceiling(), Some(UNCOMPRESSED_WINDOW_BYTES));
        let compressed = IngestCapabilities {
            zstd: true,
            ..large
        };
        assert_eq!(compressed.jsonl_ceiling(), Some(1 << 30));
        let small = IngestCapabilities {
            zstd: true,
            max_artifact_bytes: 100,
            ..large
        };
        assert_eq!(small.jsonl_ceiling(), None);
    }

    #[test]
    fn the_ceiling_outlives_the_queue_handle() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("queue.sqlite3");
        let queue = OfflineQueue::open(&file).unwrap();
        assert_eq!(queue.ingest_ceiling(), None);
        queue.record_ingest_ceiling(Some(1 << 30)).unwrap();
        drop(queue);
        let reopened = OfflineQueue::open(&file).unwrap();
        assert_eq!(reopened.ingest_ceiling(), Some(1 << 30));
        reopened.record_ingest_ceiling(None).unwrap();
        assert_eq!(OfflineQueue::open(&file).unwrap().ingest_ceiling(), None);
    }
}
