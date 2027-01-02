//! The body one artifact upload puts on the wire: compressed or not, whole
//! or only what was appended since the last upload of the same file.
//!
//! A growing transcript used to go up whole after every change. A 126 MB
//! session went up 52 times in one day. Against an archive that reports
//! `ingest.append`, a file whose bytes still begin with the bytes it last
//! uploaded sends only the rest, and against one that reports `ingest.zstd`
//! the body is compressed. The path's sha256 always names the whole,
//! uncompressed, redacted content.

use rusqlite::{OptionalExtension, params};

use crate::capabilities::IngestCapabilities;
use crate::enqueue::sha256_bytes;
use crate::error::DaemonError;
use crate::manifest::SyncTransport;
use crate::queue::{OfflineQueue, QueuedArtifact};

/// An artifact the archive already holds from the same source path, which
/// the new content extends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppendBase {
    pub sha256: String,
    /// The base's length in bytes, and where the body starts in the new content.
    pub offset: u64,
}

/// What `PUT /ingest/artifacts/{sha256}` carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UploadBody {
    /// The bytes on the wire: compressed when `zstd`, and only the part from
    /// `base.offset` on when `base` is set.
    pub bytes: Vec<u8>,
    pub zstd: bool,
    pub base: Option<AppendBase>,
}

impl UploadBody {
    /// The whole content, as the archive has always taken it.
    #[must_use]
    pub fn plain(bytes: Vec<u8>) -> Self {
        Self {
            bytes,
            zstd: false,
            base: None,
        }
    }

    fn encode(bytes: Vec<u8>, zstd: bool, base: Option<AppendBase>) -> Self {
        let bytes = if zstd { compress(&bytes) } else { bytes };
        Self { bytes, zstd, base }
    }
}

/// One zstd frame. The encoder is ruzstd's, pure Rust like the decoder the
/// crate already reads Codex rollouts with, and its fastest level, roughly
/// zstd level 1, is the only one it implements. The body is built whole
/// rather than streamed because a rate-limited request is sent again, and a
/// stream cannot be.
pub(crate) fn compress(bytes: &[u8]) -> Vec<u8> {
    ruzstd::encoding::compress_to_vec(bytes, ruzstd::encoding::CompressionLevel::Fastest)
}

/// Whether `bytes` are longer than `base` and begin with exactly its content.
pub(crate) fn extends(bytes: &[u8], base: &AppendBase) -> bool {
    let Ok(offset) = usize::try_from(base.offset) else {
        return false;
    };
    offset > 0 && bytes.len() > offset && sha256_bytes(&bytes[..offset]) == base.sha256
}

/// Uploads one artifact in the cheapest form the archive takes.
///
/// An append is tried when the archive takes one and the content extends
/// `base`. The archive answers 409 `base_mismatch` when it does not hold the
/// base as described, and then the whole file goes up once instead. That is
/// a request of its own, so the transport asks the upload hold again before
/// it, and a hold that came meanwhile keeps the whole file back.
pub(crate) fn send_artifact<T: SyncTransport + ?Sized>(
    transport: &T,
    artifact: &QueuedArtifact,
    bytes: Vec<u8>,
    base: Option<&AppendBase>,
    capabilities: &IngestCapabilities,
) -> Result<(), DaemonError> {
    if let Some(base) = base.filter(|base| capabilities.append && extends(&bytes, base)) {
        let tail = bytes[base.offset as usize..].to_vec();
        let body = UploadBody::encode(tail, capabilities.zstd, Some(base.clone()));
        match transport.upload_body(artifact, body) {
            Err(DaemonError::Http { status: 409, .. }) => {}
            other => return other,
        }
    }
    transport.upload_body(artifact, UploadBody::encode(bytes, capabilities.zstd, None))
}

impl OfflineQueue {
    /// The upload a new state of a file may be appended to: the most recently
    /// synced, shorter artifact from the same source path, captured under the
    /// same redaction settings. What was uploaded is the redacted copy, so a
    /// row with other settings describes other bytes. Whether the new content
    /// really begins with it is for `extends` to say.
    pub(crate) fn append_base(
        &self,
        sha256: &str,
        source_path: &str,
    ) -> Result<Option<AppendBase>, DaemonError> {
        self.connection
            .query_row(
                "SELECT base.sha256, base.size FROM artifacts AS new
                 JOIN artifacts AS base
                   ON base.source_path = new.source_path
                  AND base.redaction_key = new.redaction_key
                 WHERE new.sha256 = ?1 AND new.source_path = ?2
                   AND base.status = 'synced' AND base.sha256 <> new.sha256
                   AND base.size > 0 AND base.size < new.size
                 ORDER BY base.synced_at DESC, base.size DESC
                 LIMIT 1",
                params![sha256, source_path],
                |row| {
                    Ok(AppendBase {
                        sha256: row.get(0)?,
                        offset: row.get::<_, i64>(1)? as u64,
                    })
                },
            )
            .optional()
            .map_err(Into::into)
    }
}

#[cfg(test)]
#[path = "wire_tests.rs"]
mod tests;
