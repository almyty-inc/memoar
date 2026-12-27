//! How large a capture source may be before it is left on the machine.
//!
//! Every source is held to `MAX_ARTIFACT_BYTES`. Claude Code and Codex JSONL
//! transcripts may go further: up to `MEMOAR_MAX_JSONL_BYTES` against an
//! archive that says nothing about its size, and up to the archive's own
//! ceiling when `GET /capabilities` reports a larger one (`capabilities.rs`).
//! Databases, archives and other stores never get more.

use std::fs::{self, Metadata};
use std::path::Path;

use crate::capabilities::UNCOMPRESSED_WINDOW_BYTES;
use crate::error::DaemonError;
use crate::transport::MAX_ARTIFACT_BYTES;

const SETTING: &str = "MEMOAR_MAX_JSONL_BYTES";

/// The limit for one source file. `setting` is `MEMOAR_MAX_JSONL_BYTES`, and
/// `ceiling` the JSONL ceiling the archive last reported.
///
/// Without a reported ceiling the setting may raise the limit up to what the
/// 30 minute upload timeout covers at 256 KiB/s. With one, transcripts are
/// admitted up to it by default, and the setting can still choose a value
/// between `MAX_ARTIFACT_BYTES` and the ceiling.
fn jsonl_limit(source: &str, path: &Path, setting: Option<&str>, ceiling: Option<u64>) -> u64 {
    if !matches!(source, "claude-code" | "codex") || path.extension().is_none_or(|e| e != "jsonl") {
        return MAX_ARTIFACT_BYTES;
    }
    let chosen = setting.and_then(|value| value.parse::<u64>().ok());
    match ceiling.filter(|bytes| *bytes > MAX_ARTIFACT_BYTES) {
        Some(ceiling) => chosen.unwrap_or(ceiling).clamp(MAX_ARTIFACT_BYTES, ceiling),
        None => chosen
            .unwrap_or(MAX_ARTIFACT_BYTES)
            .clamp(MAX_ARTIFACT_BYTES, UNCOMPRESSED_WINDOW_BYTES),
    }
}

/// Stat first, and refuse the file before reading a byte of it.
///
/// `MAX_ARTIFACT_BYTES` was declared and never consulted: a 500 MB stray file
/// cost half a gigabyte of memory and of disk to learn what `metadata` knew.
pub(crate) fn stat_within_limit(
    source: &str,
    path: &Path,
    ceiling: Option<u64>,
) -> Result<Metadata, DaemonError> {
    let metadata = fs::metadata(path).map_err(|source| DaemonError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    let limit = jsonl_limit(
        source,
        path,
        std::env::var(SETTING).ok().as_deref(),
        ceiling,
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
pub(crate) fn read_source(
    source: &str,
    path: &Path,
    ceiling: Option<u64>,
) -> Result<Vec<u8>, DaemonError> {
    // The local reader opens this database read-only and selects chat keys.
    // Never hand the raw workspace database to a generic upload path.
    if source == "trae" {
        return Ok(Vec::new());
    }
    let setting = std::env::var(SETTING).ok();
    crate::source_bytes::read_source(
        path,
        decoded_limit(source, path, setting.as_deref(), ceiling),
    )
}

fn decoded_limit(source: &str, path: &Path, setting: Option<&str>, ceiling: Option<u64>) -> u64 {
    if source == "codex" && crate::source_bytes::is_compressed(path) {
        return jsonl_limit(source, &path.with_extension(""), setting, ceiling);
    }
    MAX_ARTIFACT_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    #[test]
    fn large_jsonl_requires_an_explicit_supported_source_and_budget() {
        let path = Path::new("log.jsonl");
        let large = Some("900000000");
        assert_eq!(jsonl_limit("codex", path, None, None), MAX_ARTIFACT_BYTES);
        assert_eq!(
            jsonl_limit("opencode", path, large, None),
            MAX_ARTIFACT_BYTES
        );
        assert_eq!(
            jsonl_limit("codex", Path::new("a.db"), large, None),
            MAX_ARTIFACT_BYTES
        );
        let limit = jsonl_limit("claude-code", path, large, None);
        assert_eq!(limit, 448 * MIB);
        assert!(
            limit
                <= crate::transport::UPLOAD_TIMEOUT.as_secs()
                    * crate::transport::SLOWEST_TOLERATED_UPLOAD_BYTES_PER_SEC
        );
    }

    #[test]
    fn an_archive_that_takes_more_admits_larger_transcripts_only() {
        let path = Path::new("log.jsonl");
        let ceiling = Some(1024 * MIB);
        assert_eq!(jsonl_limit("claude-code", path, None, ceiling), 1024 * MIB);
        assert_eq!(jsonl_limit("codex", path, None, ceiling), 1024 * MIB);
        // The setting still chooses, inside the archive's ceiling.
        assert_eq!(
            jsonl_limit("codex", path, Some("314572800"), ceiling),
            300 * MIB
        );
        assert_eq!(
            jsonl_limit("codex", path, Some("9999999999"), ceiling),
            1024 * MIB
        );
        assert_eq!(
            jsonl_limit("codex", path, Some("1"), ceiling),
            MAX_ARTIFACT_BYTES
        );
        // Never for databases, archives, other sources or compressed files.
        for (source, other) in [
            ("codex", "state.db"),
            ("claude-code", "export.zip"),
            ("codex", "rollout.jsonl.zst"),
            ("opencode", "log.jsonl"),
        ] {
            assert_eq!(
                jsonl_limit(source, Path::new(other), None, ceiling),
                MAX_ARTIFACT_BYTES,
                "{source} {other}"
            );
        }
        // A ceiling at or below today's limit changes nothing.
        assert_eq!(
            jsonl_limit("codex", path, Some("469762048"), Some(MAX_ARTIFACT_BYTES)),
            448 * MIB
        );
    }

    #[test]
    fn a_reported_ceiling_is_applied_before_reading() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("session.jsonl");
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_ARTIFACT_BYTES + 1)
            .unwrap();
        let refused = stat_within_limit("claude-code", &path, None).unwrap_err();
        assert!(matches!(refused, DaemonError::TooLarge { .. }), "{refused}");
        assert!(stat_within_limit("claude-code", &path, Some(1024 * MIB)).is_ok());
        assert!(stat_within_limit("cursor", &path, Some(1024 * MIB)).is_err());
    }

    #[test]
    fn only_compressed_codex_jsonl_can_opt_into_a_higher_decode_limit() {
        let path = Path::new("rollout-1.jsonl.zst");
        let large = Some("469762048");
        assert_eq!(jsonl_limit("codex", path, large, None), MAX_ARTIFACT_BYTES);
        assert_eq!(decoded_limit("codex", path, None, None), MAX_ARTIFACT_BYTES);
        assert_eq!(decoded_limit("codex", path, large, None), 448 * MIB);
        assert_eq!(
            decoded_limit("codex", path, None, Some(1024 * MIB)),
            1024 * MIB
        );
        assert_eq!(
            decoded_limit("claude-code", path, large, None),
            MAX_ARTIFACT_BYTES
        );
        assert_eq!(
            decoded_limit("codex", Path::new("a.db.zst"), large, None),
            MAX_ARTIFACT_BYTES
        );
    }
}
