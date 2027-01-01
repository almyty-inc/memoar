//! How a [`SyncEngine`] is set up: workers, pacing, re-queueing and the hold.

use super::SyncEngine;
use crate::error::DaemonError;
use crate::hold::Hold;
use crate::redaction::RedactionConfig;
use crate::upload::Pacer;

impl<T> SyncEngine<T> {
    /// Up to `workers` uploads in flight at once.
    #[must_use]
    pub fn with_workers(mut self, workers: usize) -> Self {
        self.workers = workers.max(1);
        self
    }

    /// Uploads spaced to at most `per_minute` a minute. 0 does not pace.
    ///
    /// The archive allows each route 300 requests a minute. Sending as fast
    /// as possible spent that in seconds, then every request waited out a
    /// 429 and a whole minute's `Retry-After`: progress came in bursts.
    #[must_use]
    pub fn with_upload_rate(mut self, per_minute: u32) -> Self {
        self.policy.pacer = Pacer::per_minute(per_minute);
        self
    }

    /// Re-queue a source that changed after it was hashed, with this redaction.
    #[must_use]
    pub fn with_requeue(mut self, redaction: RedactionConfig) -> Self {
        self.requeue = Some(redaction);
        self
    }

    /// What is held back, asked again right before every request: a set of
    /// sources, or a [`Hold`] that can also stop everything.
    #[must_use]
    pub fn with_source_filter<H: Into<Hold>>(
        mut self,
        hold: impl Fn() -> Result<H, DaemonError> + Send + Sync + 'static,
    ) -> Self {
        self.policy.hold = Some(Box::new(move || hold().map(Into::into)));
        self
    }
}
