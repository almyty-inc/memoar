//! What account sync keeps per service between passes. The desktop app
//! writes it to `<data dir>/account-sync/<service>/state.json`, the browser
//! extension to its own storage, in the same JSON.
//!
//! Only stamps and counts: which conversations were fetched at which change,
//! how far today's allowance went, and how the last pass ended. Attachment
//! files are listed by id with the name, type and size the service gave and
//! whether they were fetched. No cookie, token or conversation text is ever
//! written here.

use std::collections::BTreeMap;

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

/// How the last pass ended, which the status line shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Health {
    /// Never ran, or ran and finished.
    #[default]
    Ok,
    /// The session holds no sign-in. Nothing runs until the person signs in.
    NeedsSignIn,
    /// The service asked for fewer requests. Nothing runs before `until`.
    Throttled { until: DateTime<Utc> },
    /// Today's allowance is spent. The pass resumes tomorrow.
    Capped,
    /// Something else stopped the pass. Tried again on the next one.
    Failed { message: String },
}

/// Every field defaults, so a file from an older build still reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncState {
    /// The person connected this service and has not disconnected it.
    pub connected: bool,
    pub paused: bool,
    /// Conversation id to the change stamp it was fetched at.
    pub known: BTreeMap<String, String>,
    /// A completed pass allows early stopping at a known stamp. Older clients
    /// kept "backfilled" true across incomplete passes. Ignore that flag once
    /// on upgrade so a fresh listing can recover gaps using the saved stamps.
    #[serde(rename = "listingComplete")]
    pub backfilled: bool,
    pub last_sync_at: Option<DateTime<Utc>>,
    pub retry_at: Option<DateTime<Utc>>,
    pub health: Health,
    /// Throttled passes in a row, which doubles the wait each time.
    pub strikes: u32,
    pub day: Option<NaiveDate>,
    /// Conversations fetched on `day`, plus each file download request.
    pub fetched_today: u32,
    /// Unreadable stamps retry after fresh work, so they cannot fill every batch.
    pub deferred: BTreeMap<String, String>,
    /// Virtual time of the next conversation credit. Past slots can accumulate.
    pub next_slot: Option<DateTime<Utc>>,
    /// Slow recovery after a provider throttle, independent of consecutive errors.
    pub slowdown: u32,
    /// First id in the listing and the first offset still needing a fetch.
    pub resume: Option<(String, usize)>,
    /// Conversations skipped in the last pass because their shape was unknown.
    pub skipped: u32,
    /// Only ids and timestamps. Never store messages in the listing cache.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inventory: Option<super::inventory::Inventory>,
    /// Attachment files by the service's own id: where each was named, its
    /// listed name, type and size, and whether it was fetched.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub files: BTreeMap<String, super::files::FileEntry>,
    /// A one-pass preference, never a URL or a persisted override of a retry time.
    #[serde(skip)]
    pub preferred_file: Option<String>,
    /// The attachments of conversations stored before files were fetched
    /// have been listed.
    pub files_indexed: bool,
    /// The attachment rules that listing used. A newer build that finds more
    /// files lists the stored conversations again.
    pub files_rules: u32,
}

impl SyncState {
    /// How long after a pass the next one is due: sooner while a backfill has credits.
    #[must_use]
    pub fn interval(&self) -> chrono::Duration {
        if !self.backfilled && self.next_slot.is_some() && self.slowdown == 0 && self.skipped == 0 {
            chrono::Duration::minutes(15)
        } else {
            chrono::Duration::from_std(crate::PASS_INTERVAL).unwrap_or(chrono::Duration::MAX)
        }
    }
    /// Whether a scheduled pass should run now.
    #[must_use]
    pub fn due(&self, now: DateTime<Utc>) -> bool {
        if !self.connected || self.paused || self.next_slot.is_some_and(|at| at > now) {
            return false;
        }
        match &self.health {
            Health::NeedsSignIn => false,
            Health::Throttled { until } => now >= *until,
            Health::Capped => self.day != Some(now.date_naive()),
            Health::Ok | Health::Failed { .. } => true,
        }
    }

    /// Whether what this service queued may be uploaded: only while the person
    /// has it switched on and not paused. A host holds the rest back, unchanged,
    /// until the service is on again.
    #[must_use]
    pub fn accepts_uploads(&self) -> bool {
        self.connected && !self.paused
    }

    /// Forgets everything but that the service exists: what disconnecting does.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Whether a scheduled pass should run: due by its state, and the last pass
/// far enough behind to have earned more credits.
#[must_use]
pub fn scheduled(state: &SyncState, now: DateTime<Utc>) -> bool {
    let interval = state.interval();
    if !state.due(now) {
        return false;
    }
    match state.health {
        Health::Failed { .. } => state.retry_at.is_none_or(|at| now >= at),
        Health::Throttled { .. } | Health::Capped => true,
        _ => state.last_sync_at.is_none_or(|at| now - at >= interval),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_partial_file_reads_with_defaults() {
        // The shape `agent/scripts/test-desktop.sh` seeds for the UI tests.
        let state: SyncState =
            serde_json::from_str(r#"{"connected":true,"health":{"kind":"needsSignIn"}}"#).unwrap();
        assert!(state.connected);
        assert_eq!(state.health, Health::NeedsSignIn);
        assert!(state.known.is_empty());
    }

    #[test]
    fn only_a_switched_on_service_that_is_not_paused_uploads() {
        let on = SyncState {
            connected: true,
            ..SyncState::default()
        };
        assert!(on.accepts_uploads());
        assert!(
            !SyncState {
                paused: true,
                ..on.clone()
            }
            .accepts_uploads()
        );
        assert!(!SyncState::default().accepts_uploads());
    }
}
