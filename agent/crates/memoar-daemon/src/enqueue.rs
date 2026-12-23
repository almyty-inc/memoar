//! Taking a file into the queue: its hash and where it is, not a copy of it.
//!
//! Every artifact used to be written into the blob directory at capture, so
//! a first sync of 58 GB of sessions needed 58 GB more before it uploaded
//! anything, and filled the disk at 36 GB. A row now names the source file
//! and its hash, and the upload reads the source and checks the hash. A
//! private copy is still kept where the source cannot stand in for the bytes:
//! content redaction changed, and databases the tools rewrite in place.

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::fs::{self, Metadata};
use std::path::Path;
use std::time::SystemTime;

use crate::artifact::redact_artifact;
use crate::blobs::write_blob_once;
use crate::error::DaemonError;
use crate::queue::{OfflineQueue, QueueStatus, QueuedArtifact};
use crate::redaction::RedactionConfig;
use crate::transport::MAX_ARTIFACT_BYTES;
use crate::workspace::WorkspaceResolver;

/// Only metadata is held between preparing a file and committing its row.
/// Masked bytes are already on disk, never accumulated for an entire batch.
pub(crate) struct Prepared {
    sha256: String,
    source_path: String,
    size: i64,
    source: String,
    local_path: String,
    modified: String,
    replacements: i64,
    source_size: i64,
    key: String,
    workspace: Option<String>,
    synced: bool,
}

impl OfflineQueue {
    pub fn enqueue(&self, source: &str, path: &Path) -> Result<QueuedArtifact, DaemonError> {
        self.enqueue_with_redaction(source, path, RedactionConfig::disabled())
    }

    pub fn enqueue_with_redaction(
        &self,
        source: &str,
        path: &Path,
        redaction: RedactionConfig,
    ) -> Result<QueuedArtifact, DaemonError> {
        let metadata = stat_within_limit(source, path)?;
        let bytes = read_source(source, path)?;
        let workspace = WorkspaceResolver::new().resolve(source, path, Some(&bytes));
        let row = self.prepare_bytes(
            source,
            path,
            &metadata,
            &bytes,
            redaction,
            workspace.as_deref(),
        )?;
        self.insert_prepared(&row)?;
        self.get(&row.sha256, &row.source_path)?.ok_or_else(|| {
            DaemonError::Protocol("queued artifact disappeared after insert".to_owned())
        })
    }

    /// Read, redact and snapshot without holding the SQLite writer lock.
    pub(crate) fn prepare_bytes(
        &self,
        source: &str,
        path: &Path,
        metadata: &Metadata,
        source_bytes: &[u8],
        redaction: RedactionConfig,
        workspace: Option<&str>,
    ) -> Result<Prepared, DaemonError> {
        let bundle = if memoar_connectors::local_profile(source) {
            Some(crate::etl::bundle(
                source,
                path,
                source_bytes,
                workspace,
                &modified_at(metadata),
            )?)
        } else {
            None
        };
        let transformed =
            redact_artifact(path, bundle.as_deref().unwrap_or(source_bytes), redaction)?;
        let sha256 = sha256_bytes(&transformed.bytes);
        let source_path = path.to_string_lossy().into_owned();
        // The bytes can be identical even when the path on the wire changed.
        // Re-declare that metadata once. Delta negotiation skips the body.
        let key = redaction_key(redaction);
        let synced = self.synced_for(&sha256, &source_path, &key)?;
        // The source stands in for the upload when it holds exactly the bytes
        // to send and will still hold them later. Nothing is kept for a row
        // the archive already has.
        let needs_copy = bundle.is_some() || transformed.replacements > 0 || must_snapshot(path);
        let local_path = if needs_copy && !synced {
            let blob = self.blob_dir.join(&sha256);
            self.ensure_space(transformed.bytes.len() as u64)?;
            write_blob_once(&blob, &transformed.bytes)?;
            blob.to_string_lossy().into_owned()
        } else {
            String::new()
        };
        Ok(Prepared {
            sha256,
            source_path,
            size: transformed.bytes.len() as i64,
            source: source.to_owned(),
            local_path,
            modified: modified_at(metadata),
            replacements: transformed.replacements as i64,
            source_size: metadata.len() as i64,
            key,
            workspace: workspace.map(str::to_owned),
            synced,
        })
    }

    pub(crate) fn insert_prepared(&self, row: &Prepared) -> Result<(), DaemonError> {
        self.connection.execute(
            "INSERT INTO artifacts
               (sha256, source_path, size, source, local_path, modified_at, status, queued_at,
                redacted, redaction_count, source_size, redaction_key, workspace)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(sha256, source_path) DO UPDATE SET
               size = excluded.size,
               source = excluded.source,
               local_path = excluded.local_path,
               modified_at = excluded.modified_at,
               queued_at = CASE WHEN artifacts.modified_at IS NOT excluded.modified_at
                 OR artifacts.redaction_key IS NOT excluded.redaction_key
                 THEN excluded.queued_at ELSE artifacts.queued_at END,
               status = CASE WHEN ?13 THEN 'synced' ELSE 'pending' END,
               attempts = CASE WHEN artifacts.redaction_key IS NOT excluded.redaction_key THEN 0 ELSE artifacts.attempts END,
               next_attempt_at = CASE WHEN artifacts.redaction_key IS NOT excluded.redaction_key THEN NULL ELSE artifacts.next_attempt_at END,
               last_error = NULL,
               redacted = excluded.redacted,
               redaction_count = excluded.redaction_count,
               source_size = excluded.source_size,
               redaction_key = excluded.redaction_key,
               workspace = excluded.workspace",
            params![
                row.sha256, row.source_path, row.size, row.source, row.local_path,
                row.modified, Utc::now().to_rfc3339(), row.replacements > 0,
                row.replacements, row.source_size, row.key, row.workspace, row.synced,
            ],
        )?;
        Ok(())
    }

    /// Revisit a cached account download when its path mask changes. Only
    /// unchanged, previously synced files qualify. Never replay a file under
    /// weaker settings, or follow a symlink out of the account cache.
    pub fn refresh_masked_file(
        &self,
        source: &str,
        path: &Path,
        masks: RedactionConfig,
    ) -> Result<bool, DaemonError> {
        if !masks.home_paths {
            return Ok(false);
        }
        let Ok(metadata) = path.symlink_metadata() else {
            return Ok(false);
        };
        if !metadata.is_file() || self.already_queued(path, &metadata, masks)? {
            return Ok(false);
        }
        let previous: Option<String> = self
            .connection
            .query_row(
                "SELECT redaction_key FROM artifacts WHERE source_path = ?1 AND source = ?2
             AND modified_at = ?3 AND source_size = ?4 AND status = 'synced'
             AND redaction_key IS NOT NULL ORDER BY queued_at DESC LIMIT 1",
                params![
                    path.to_string_lossy(),
                    source,
                    modified_at(&metadata),
                    metadata.len() as i64
                ],
                |row| row.get(0),
            )
            .optional()?;
        let Some(old) = previous else {
            return Ok(false);
        };
        if (old.contains("s1") && !masks.secrets) || (old.contains("e1") && !masks.email_addresses)
        {
            return Ok(false);
        }
        self.enqueue_with_redaction(source, path, masks)?;
        Ok(true)
    }

    /// Whether this file, at this size and modification time, was already
    /// queued with these settings. Turning off path masking applies to new
    /// captures. Avoid resending previously acknowledged history just to
    /// expose paths. Answered from a `stat`, so an
    /// unchanged store is not read and hashed again on every sync.
    pub(crate) fn already_queued(
        &self,
        path: &Path,
        metadata: &Metadata,
        redaction: RedactionConfig,
    ) -> Result<bool, DaemonError> {
        let found: Option<i64> = self
            .connection
            .query_row(
                "SELECT 1 FROM artifacts
                 WHERE source_path = ?1 AND modified_at = ?2 AND source_size = ?3
                   AND (redaction_key = ?4 OR (status = 'synced' AND redaction_key = ?5))
                 LIMIT 1",
                params![
                    path.to_string_lossy(),
                    modified_at(metadata),
                    metadata.len() as i64,
                    redaction_key(redaction),
                    redaction_key(RedactionConfig {
                        home_paths: true,
                        ..redaction
                    })
                ],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    fn synced_for(&self, sha256: &str, source_path: &str, key: &str) -> Result<bool, DaemonError> {
        let status: Option<String> = self
            .connection
            .query_row(
                "SELECT status FROM artifacts WHERE sha256 = ?1 AND source_path = ?2 AND redaction_key = ?3",
                params![sha256, source_path, key],
                |row| row.get(0),
            )
            .optional()?;
        Ok(status.as_deref().map(QueueStatus::parse) == Some(QueueStatus::Synced))
    }
}

// The maximum fits the existing 30 minute timeout at 256 KiB/s. Never
// extend the on-disk allowance to databases, archives or compressed rollouts.
fn jsonl_limit(source: &str, path: &Path, setting: Option<&str>) -> u64 {
    if !matches!(source, "claude-code" | "codex") || path.extension().is_none_or(|e| e != "jsonl") {
        return MAX_ARTIFACT_BYTES;
    }
    setting
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(MAX_ARTIFACT_BYTES)
        .clamp(MAX_ARTIFACT_BYTES, 448 * 1024 * 1024)
}

#[test]
fn large_jsonl_requires_an_explicit_supported_source_and_budget() {
    let path = Path::new("log.jsonl");
    let large = Some("900000000");
    assert_eq!(jsonl_limit("codex", path, None), MAX_ARTIFACT_BYTES);
    assert_eq!(jsonl_limit("opencode", path, large), MAX_ARTIFACT_BYTES);
    assert_eq!(
        jsonl_limit("codex", Path::new("a.db"), large),
        MAX_ARTIFACT_BYTES
    );
    let limit = jsonl_limit("claude-code", path, large);
    assert_eq!(limit, 448 * 1024 * 1024);
    assert!(
        limit
            <= crate::transport::UPLOAD_TIMEOUT.as_secs()
                * crate::transport::SLOWEST_TOLERATED_UPLOAD_BYTES_PER_SEC
    );
}

/// Stat first, and refuse the file before reading a byte of it.
///
/// `MAX_ARTIFACT_BYTES` was declared and never consulted: a 500 MB stray file
/// cost half a gigabyte of memory and of disk to learn what `metadata` knew.
pub(crate) fn stat_within_limit(source: &str, path: &Path) -> Result<Metadata, DaemonError> {
    let metadata = fs::metadata(path).map_err(|source| DaemonError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    let limit = jsonl_limit(
        source,
        path,
        std::env::var("MEMOAR_MAX_JSONL_BYTES").ok().as_deref(),
    );
    if metadata.len() > limit {
        return Err(DaemonError::TooLarge {
            path: path.to_path_buf(),
            size: metadata.len(),
            limit,
        });
    }
    Ok(metadata)
}

/// The bytes the parser reads: a compressed rollout comes back decompressed.
pub(crate) fn read_source(source: &str, path: &Path) -> Result<Vec<u8>, DaemonError> {
    // The local reader opens this database read-only and selects chat keys.
    // Never hand the raw workspace database to a generic upload path.
    if source == "trae" {
        return Ok(Vec::new());
    }
    let setting = std::env::var("MEMOAR_MAX_JSONL_BYTES").ok();
    crate::source_bytes::read_source(path, decoded_limit(source, path, setting.as_deref()))
}

fn decoded_limit(source: &str, path: &Path, setting: Option<&str>) -> u64 {
    if source == "codex" && crate::source_bytes::is_compressed(path) {
        return jsonl_limit(source, &path.with_extension(""), setting);
    }
    MAX_ARTIFACT_BYTES
}

#[test]
fn only_compressed_codex_jsonl_can_opt_into_a_higher_decode_limit() {
    let path = Path::new("rollout-1.jsonl.zst");
    let large = Some("469762048");
    assert_eq!(jsonl_limit("codex", path, large), MAX_ARTIFACT_BYTES);
    assert_eq!(decoded_limit("codex", path, None), MAX_ARTIFACT_BYTES);
    assert_eq!(decoded_limit("codex", path, large), 448 * 1024 * 1024);
    assert_eq!(
        decoded_limit("claude-code", path, large),
        MAX_ARTIFACT_BYTES
    );
    assert_eq!(
        decoded_limit("codex", Path::new("a.db.zst"), large),
        MAX_ARTIFACT_BYTES
    );
}

/// A source file's modification time as the queue records it.
pub(crate) fn modified_at(metadata: &Metadata) -> String {
    modified_instant(metadata).to_rfc3339()
}

pub(crate) fn modified_instant(metadata: &Metadata) -> DateTime<Utc> {
    metadata.modified().unwrap_or(SystemTime::now()).into()
}

/// The redaction settings a row was captured under, so turning a mask on
/// makes every file pending upload be read again rather than sent as it was.
pub(crate) fn redaction_key(redaction: RedactionConfig) -> String {
    format!(
        "s{}e{}h{}{}",
        u8::from(redaction.secrets),
        u8::from(redaction.email_addresses),
        u8::from(redaction.home_paths),
        if redaction.home_paths { "-path2" } else { "" }
    )
}

/// Stores the tools rewrite in place while they run: SQLite databases and
/// their journals. Reading one back at upload would find different bytes
/// almost every time, so the bytes hashed at capture are kept.
pub(crate) fn must_snapshot(path: &Path) -> bool {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    [
        ".db", ".sqlite", ".sqlite3", ".vscdb", "-wal", "-shm", "-journal",
    ]
    .iter()
    .any(|suffix| name.ends_with(suffix))
}

#[must_use]
pub fn sha256_bytes(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
