//! The ingest wire types and the transport contract the sync engine works through.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use crate::capabilities::IngestCapabilities;
use crate::error::DaemonError;
use crate::queue::QueuedArtifact;
use crate::wire::UploadBody;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestArtifact {
    pub sha256: String,
    pub size: u64,
    pub source: String,
    pub source_path: String,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestManifest {
    pub machine_id: String,
    pub batch_id: String,
    pub artifacts: Vec<ManifestArtifact>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestReceipt {
    pub batch_id: String,
    pub accepted: u64,
    pub duplicate: u64,
    pub queued_at: String,
}

pub trait SyncTransport {
    fn missing(&self, machine_id: &str, hashes: &[String]) -> Result<HashSet<String>, DaemonError>;
    /// Sends the whole artifact, uncompressed.
    fn upload(&self, artifact: &QueuedArtifact, bytes: Vec<u8>) -> Result<(), DaemonError>;
    fn submit_manifest(&self, manifest: &IngestManifest) -> Result<IngestReceipt, DaemonError>;

    /// Declares `manifest`, whose rows come from `sources`, the engine's own
    /// source ids. A transport that holds uploads by source reads them right
    /// before it sends. One that does not declares it as `submit_manifest`.
    fn submit_manifest_from(
        &self,
        manifest: &IngestManifest,
        sources: &[&str],
    ) -> Result<IngestReceipt, DaemonError> {
        let _ = sources;
        self.submit_manifest(manifest)
    }

    /// What the archive accepts beyond a whole uncompressed file. Asked once
    /// per sync run. A transport that cannot tell reports nothing extra.
    fn ingest_capabilities(&self) -> IngestCapabilities {
        IngestCapabilities::default()
    }

    /// Sends a body prepared for what `ingest_capabilities` reported. The
    /// engine builds a compressed or append body only for a transport that
    /// reported it, so the default, which sends the bytes as a whole file,
    /// only ever sees a plain one.
    fn upload_body(&self, artifact: &QueuedArtifact, body: UploadBody) -> Result<(), DaemonError> {
        self.upload(artifact, body.bytes)
    }
}
