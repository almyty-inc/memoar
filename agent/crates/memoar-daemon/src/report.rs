//! What one sync pass, or a whole drain, did.

use serde::Serialize;

use crate::blobs::PruneReport;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub batch_id: Option<String>,
    pub considered: usize,
    pub uploaded: usize,
    pub duplicates: usize,
    /// Artifacts the server would not take. They stay queued for the next run.
    pub failed: usize,
    /// Sources that changed after they were hashed, queued again as they are.
    pub changed: usize,
    /// Sources deleted before they could be uploaded.
    pub vanished: usize,
    pub bytes_uploaded: u64,
    /// Private copies given back once nothing waiting needed them.
    pub copies: PruneReport,
}

impl SyncReport {
    /// Combine partial drains from the same capture.
    pub fn absorb(&mut self, pass: &SyncReport) {
        self.copies.released += pass.copies.released;
        self.copies.removed += pass.copies.removed;
        self.copies.removed_bytes += pass.copies.removed_bytes;
        self.considered += pass.considered;
        self.uploaded += pass.uploaded;
        self.duplicates += pass.duplicates;
        self.failed += pass.failed;
        self.changed += pass.changed;
        self.vanished += pass.vanished;
        self.bytes_uploaded += pass.bytes_uploaded;
        self.batch_id = pass.batch_id.clone().or(self.batch_id.take());
    }
}
