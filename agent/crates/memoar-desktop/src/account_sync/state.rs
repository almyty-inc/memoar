//! What account sync keeps per service between passes, in
//! `<data dir>/account-sync/<service>/state.json`.
//!
//! Only stamps and counts: which conversations were fetched at which change,
//! how far today's allowance went, and how the last pass ended. Attachment
//! files are listed by id with the name, type and size the service gave and
//! whether they were fetched. No cookie, token or conversation text is ever
//! written here.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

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
    pub(crate) preferred_file: Option<String>,
    /// The attachments of conversations stored before files were fetched
    /// have been listed.
    pub files_indexed: bool,
    /// The attachment rules that listing used. A newer build that finds more
    /// files lists the stored conversations again.
    pub files_rules: u32,
}

impl SyncState {
    pub(super) fn interval(&self) -> chrono::Duration {
        if !self.backfilled && self.next_slot.is_some() && self.slowdown == 0 && self.skipped == 0 {
            chrono::Duration::minutes(15)
        } else {
            chrono::Duration::from_std(super::PASS_INTERVAL).unwrap_or(chrono::Duration::MAX)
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

    /// Forgets everything but that the service exists: what disconnecting does.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Where one service's files live.
#[derive(Debug, Clone)]
pub struct ServiceDir {
    root: PathBuf,
}

impl ServiceDir {
    #[must_use]
    pub fn new(data_dir: &Path, service: &str) -> Self {
        Self {
            root: data_dir.join("account-sync").join(service),
        }
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    #[must_use]
    pub fn conversations(&self) -> PathBuf {
        self.root.join("conversations")
    }

    /// Attachment files, each named by the service's own file id.
    #[must_use]
    pub fn files(&self) -> PathBuf {
        self.root.join("files")
    }

    /// The web view's own storage: cookies, local storage, cache.
    #[must_use]
    pub fn web_data(&self) -> PathBuf {
        self.root.join("web")
    }

    fn state_file(&self) -> PathBuf {
        self.root.join("state.json")
    }

    /// The kept state, or a fresh one when there is none or it cannot be read.
    #[must_use]
    pub fn load(&self) -> SyncState {
        fs::read(self.state_file())
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Writes the state through a temporary file, so a crash leaves the old one.
    ///
    /// # Errors
    /// When the directory or the file cannot be written.
    pub fn save(&self, state: &SyncState) -> std::io::Result<()> {
        fs::create_dir_all(&self.root)?;
        let bytes = serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?;
        write_atomically(&self.state_file(), &bytes)
    }

    /// Deletes the stored session: the web view's cookies and storage.
    ///
    /// The fetched conversations stay. They are already in the upload queue,
    /// which reads them from here, and the archive keeps them anyway.
    ///
    /// # Errors
    /// When the directory exists and cannot be removed.
    pub fn remove_web_data(&self) -> std::io::Result<()> {
        match fs::remove_dir_all(self.web_data()) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// Writes `bytes` to `path` through a sibling temporary file.
///
/// # Errors
/// When either file cannot be written or renamed.
pub fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let temporary = path.with_extension("partial");
    {
        let mut file = fs::File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)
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
    fn saves_and_loads_and_keeps_conversations_when_the_session_goes() {
        let temp = tempfile::tempdir().unwrap();
        let dir = ServiceDir::new(temp.path(), "claude");
        let mut state = SyncState {
            connected: true,
            ..SyncState::default()
        };
        state.known.insert("c".into(), "1".into());
        dir.save(&state).unwrap();
        assert_eq!(dir.load(), state);
        assert_eq!(
            ServiceDir::new(temp.path(), "none").load(),
            SyncState::default()
        );

        fs::create_dir_all(dir.web_data().join("cookies")).unwrap();
        write_atomically(&dir.conversations().join("c.json"), b"{}").unwrap();
        dir.remove_web_data().unwrap();
        dir.remove_web_data().unwrap();
        assert!(!dir.web_data().exists());
        assert!(dir.conversations().join("c.json").exists());
    }
}
