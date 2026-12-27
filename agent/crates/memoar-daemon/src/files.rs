//! Files a chat service stores, such as images and PDFs attached to a
//! conversation, taken into the queue with their media type and name.
//!
//! Redaction rewrites text. A binary file run through it would come out
//! corrupted or be refused as unscannable, so only text media types are
//! redacted and every other file goes up as the service sent it.

use std::path::Path;

use crate::enqueue::{redaction_key, stat_within_limit};
use crate::error::DaemonError;
use crate::queue::{OfflineQueue, QueuedArtifact};
use crate::redaction::RedactionConfig;

/// What travels with a file's upload in `x-memoar-content-type` and
/// `x-memoar-file-name`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileMeta {
    pub content_type: Option<String>,
    pub file_name: Option<String>,
}

impl FileMeta {
    /// The file facts a queued row carries, or `None` for any other artifact.
    #[must_use]
    pub fn of(artifact: &QueuedArtifact) -> Option<Self> {
        (artifact.content_type.is_some() || artifact.file_name.is_some()).then(|| Self {
            content_type: artifact.content_type.clone(),
            file_name: artifact.file_name.clone(),
        })
    }
}

/// Whether `content_type` names text that redaction can rewrite safely.
#[must_use]
pub fn is_text_media(content_type: Option<&str>) -> bool {
    let Some(value) = content_type else {
        return false;
    };
    let essence = value
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence.starts_with("text/")
        || essence.ends_with("+json")
        || essence.ends_with("+xml")
        || matches!(
            essence.as_str(),
            "application/json"
                | "application/x-ndjson"
                | "application/xml"
                | "application/javascript"
                | "application/x-yaml"
                | "application/yaml"
                | "application/x-sh"
                | "application/sql"
        )
}

impl OfflineQueue {
    /// Queues one stored file under its `<service>-file` source.
    ///
    /// The configured masks apply to the content only for text media types.
    /// The row still records them, so the source path is masked on the wire
    /// as it is for the service's conversations.
    pub fn enqueue_file(
        &self,
        source: &str,
        path: &Path,
        file: &FileMeta,
        redaction: RedactionConfig,
    ) -> Result<QueuedArtifact, DaemonError> {
        let metadata = stat_within_limit(source, path, self.ingest_ceiling())?;
        let bytes = std::fs::read(path).map_err(|error| DaemonError::Io {
            path: path.to_path_buf(),
            source: error,
        })?;
        let content = if is_text_media(file.content_type.as_deref()) {
            redaction
        } else {
            RedactionConfig::disabled()
        };
        let mut row = self.prepare_bytes(source, path, &metadata, &bytes, content, None)?;
        row.key = redaction_key(redaction);
        row.synced = self.synced_for(&row.sha256, &row.source_path, &row.key)?;
        row.content_type.clone_from(&file.content_type);
        row.file_name.clone_from(&file.file_name);
        self.insert_prepared(&row)?;
        self.get(&row.sha256, &row.source_path)?
            .ok_or_else(|| DaemonError::Protocol("queued file disappeared after insert".to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn masks() -> RedactionConfig {
        RedactionConfig {
            secrets: true,
            email_addresses: true,
            home_paths: false,
        }
    }

    fn meta(content_type: &str, name: &str) -> FileMeta {
        FileMeta {
            content_type: Some(content_type.to_owned()),
            file_name: Some(name.to_owned()),
        }
    }

    #[test]
    fn text_media_types_are_told_apart_from_binary_ones() {
        assert!(is_text_media(Some("text/plain; charset=utf-8")));
        assert!(is_text_media(Some("application/json")));
        assert!(is_text_media(Some("application/vnd.api+json")));
        assert!(!is_text_media(Some("image/png")));
        assert!(!is_text_media(Some("application/pdf")));
        assert!(!is_text_media(Some("application/octet-stream")));
        assert!(!is_text_media(None));
    }

    #[test]
    fn a_binary_file_is_queued_unchanged_with_its_media_type_and_name() {
        let temp = tempfile::tempdir().unwrap();
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let path = temp.path().join("file-1");
        // Bytes that are not UTF-8 and hold an address redaction would mask.
        let body = [&[0xff_u8, 0x00, 0xfe][..], b" someone@example.invalid"].concat();
        std::fs::write(&path, &body).unwrap();

        let row = queue
            .enqueue_file(
                "chatgpt-web-file",
                &path,
                &meta("image/png", "plot.png"),
                masks(),
            )
            .unwrap();

        assert_eq!(row.sha256, crate::enqueue::sha256_bytes(&body));
        assert_eq!(row.content_path(), path.as_path());
        assert!(!row.redacted);
        assert_eq!(row.content_type.as_deref(), Some("image/png"));
        assert_eq!(row.file_name.as_deref(), Some("plot.png"));
        let pending = queue.pending(10).unwrap();
        assert_eq!(pending[0].source, "chatgpt-web-file");
        assert_eq!(pending[0].file_name.as_deref(), Some("plot.png"));
    }

    #[test]
    fn a_file_path_on_the_wire_ends_in_files_and_the_id_masked_or_not() {
        let temp = tempfile::tempdir().unwrap();
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let path = temp.path().join("files").join("file-1");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, [0xff_u8, 0x00]).unwrap();
        let home = RedactionConfig {
            home_paths: true,
            ..masks()
        };

        let row = queue
            .enqueue_file("claude-web-file", &path, &meta("image/png", "a.png"), home)
            .unwrap();

        let wire = row.upload_path();
        assert!(wire.starts_with("/home/[REDACTED_USER]/"), "{wire}");
        assert!(wire.ends_with("/files/file-1"), "{wire}");
        let mut windows = row.clone();
        windows.source_path = r"C:\Users\someone\memoar\files\file-1".to_owned();
        windows.path_masks = RedactionConfig::disabled();
        assert_eq!(
            windows.upload_path(),
            "C:/Users/someone/memoar/files/file-1"
        );
        windows.source = "claude-web".to_owned();
        assert!(windows.upload_path().contains('\\'));
    }

    #[test]
    fn a_text_file_is_redacted_like_a_conversation() {
        let temp = tempfile::tempdir().unwrap();
        let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
        let path = temp.path().join("file-2");
        std::fs::write(&path, "write to someone@example.invalid").unwrap();

        let row = queue
            .enqueue_file(
                "claude-web-file",
                &path,
                &meta("text/plain", "notes.txt"),
                masks(),
            )
            .unwrap();

        assert!(row.redacted);
        let sent = std::fs::read(row.content_path()).unwrap();
        assert!(!String::from_utf8_lossy(&sent).contains("someone@example.invalid"));
    }

    #[test]
    fn a_queue_from_schema_4_gains_the_file_columns_and_keeps_its_rows() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("queue.sqlite3");
        {
            let old = rusqlite::Connection::open(&file).unwrap();
            old.execute_batch(
                "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO metadata VALUES ('schema_version', '4');
                 CREATE TABLE artifacts (
                   sha256 TEXT NOT NULL, source_path TEXT NOT NULL, size INTEGER NOT NULL,
                   source TEXT NOT NULL, local_path TEXT NOT NULL, modified_at TEXT NOT NULL,
                   status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
                   last_error TEXT, queued_at TEXT NOT NULL, synced_at TEXT,
                   redacted INTEGER NOT NULL DEFAULT 0, redaction_count INTEGER NOT NULL DEFAULT 0,
                   next_attempt_at TEXT, source_size INTEGER, redaction_key TEXT, workspace TEXT,
                   PRIMARY KEY (sha256, source_path));
                 INSERT INTO artifacts (sha256, source_path, size, source, local_path,
                   modified_at, queued_at)
                 VALUES ('ab', '/x/c.json', 2, 'claude-web', '', '2026-12-01T00:00:00+00:00',
                   '2026-12-01T00:00:00+00:00');",
            )
            .unwrap();
        }

        let queue = OfflineQueue::open(&file).unwrap();

        let rows = queue.pending(10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].content_type, None);
        assert_eq!(rows[0].file_name, None);
        assert_eq!(FileMeta::of(&rows[0]), None);
        assert_eq!(
            queue.metadata("schema_version").unwrap().as_deref(),
            Some("5")
        );
    }
}
