//! The blocking operations behind the Chat accounts page: connect, check,
//! sync, pause, disconnect. Each reads and writes the service's state on disk
//! and talks to the web view, so the window runs them on a background thread.
//!
//! One pass or check runs at a time across every service: concurrency 1.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};

use super::engine::{self, Outcome};
use super::pacing::{Jitter, Limits, SystemClock};
use super::service::{Service, SyncError};
use super::sink::{QueueSink, configured_redaction};
use super::state::{Health, ServiceDir, SyncState};
use super::web::{Site, WebHost, WebTransport};
use super::{PASS_INTERVAL, by_id};
use crate::paths::Paths;

pub struct AccountSync {
    data_dir: PathBuf,
    config_dir: PathBuf,
    host: Option<Arc<dyn WebHost>>,
    one_at_a_time: Mutex<()>,
}

/// Whether a scheduled pass should run: due by its state, and the last pass
/// at least [`PASS_INTERVAL`] ago.
#[must_use]
pub fn scheduled(state: &SyncState, now: DateTime<Utc>) -> bool {
    let interval = chrono::Duration::from_std(PASS_INTERVAL).unwrap_or(chrono::Duration::MAX);
    if !state.due(now) {
        return false;
    }
    match state.health {
        Health::Failed { .. } => state.retry_at.is_none_or(|at| now >= at),
        Health::Throttled { .. } => true,
        _ => state.last_sync_at.is_none_or(|at| now - at >= interval),
    }
}

impl AccountSync {
    #[must_use]
    pub fn new(paths: &Paths, host: Option<Arc<dyn WebHost>>) -> Self {
        Self {
            data_dir: paths.data_dir.clone(),
            config_dir: paths.config_dir.clone(),
            host,
            one_at_a_time: Mutex::new(()),
        }
    }

    /// Whether this system has a web view account sync can use.
    #[must_use]
    pub fn available(&self) -> bool {
        self.host.is_some()
    }

    fn dir(&self, id: &str) -> ServiceDir {
        ServiceDir::new(&self.data_dir, id)
    }

    #[must_use]
    pub fn state(&self, id: &str) -> SyncState {
        self.dir(id).load()
    }

    /// Count only chats in this connection's checkpoint. Older versions of
    /// the same chat and files from a previous connection do not add to it.
    pub(crate) fn uploaded(&self, id: &str) -> Option<usize> {
        let state = self.state(id);
        if !state.connected || state.known.is_empty() {
            return None;
        }
        let file = self.data_dir.join("queue.sqlite3");
        if !file.is_file() {
            return None;
        }
        let queue = memoar_daemon::OfflineQueue::open(&file).ok()?;
        let paths = queue.uploaded_paths(by_id(id)?.info().source).ok()?;
        let dir = self.dir(id).conversations();
        Some(
            state
                .known
                .keys()
                .filter(|key| {
                    let path = dir.join(super::sink::file_name(key));
                    paths.contains(path.to_string_lossy().as_ref())
                })
                .count(),
        )
    }

    fn save(&self, id: &str, state: &SyncState) -> Result<(), String> {
        self.dir(id).save(state).map_err(|error| error.to_string())
    }

    fn site(&self, service: &dyn Service) -> Site {
        Site::of(service.info(), self.dir(service.info().id).web_data())
    }

    fn host(&self) -> Result<&Arc<dyn WebHost>, String> {
        self.host.as_ref().ok_or_else(|| {
            "Account sync needs macOS 14, Windows with WebView2 or Linux with WebKitGTK 6."
                .to_owned()
        })
    }

    /// Marks the service connected and opens its sign-in window.
    ///
    /// # Errors
    /// When there is no web view or the state cannot be written.
    pub fn connect(&self, id: &str) -> Result<SyncState, String> {
        let service = by_id(id).ok_or("No such service")?;
        let host = self.host()?;
        let mut state = self.state(id);
        state.connected = true;
        state.paused = false;
        if state.health != Health::Ok || state.last_sync_at.is_none() {
            state.health = Health::NeedsSignIn;
        }
        self.save(id, &state)?;
        host.open_sign_in(&self.site(service));
        Ok(state)
    }

    #[must_use]
    pub fn sign_in_open(&self, id: &str) -> bool {
        match (by_id(id), &self.host) {
            (Some(service), Some(host)) => host.sign_in_open(&self.site(service)),
            _ => false,
        }
    }

    /// Asks the service whether the session is signed in, and records it.
    /// Closes the sign-in window once it is.
    #[must_use]
    pub fn check(&self, id: &str) -> SyncState {
        let mut state = self.state(id);
        let (Some(service), Ok(host)) = (by_id(id), self.host()) else {
            return state;
        };
        let _turn = self
            .one_at_a_time
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let site = self.site(service);
        let mut transport = WebTransport::new(host.clone(), site.clone());
        match service.account(&mut transport) {
            Ok(_) => {
                host.close_sign_in(&site);
                if state.health == Health::NeedsSignIn {
                    state.health = Health::Ok;
                }
            }
            Err(SyncError::SignedOut) => state.health = Health::NeedsSignIn,
            // Not a verdict on the sign-in: leave what was known.
            Err(_) => {}
        }
        let _ = self.save(id, &state);
        state
    }

    /// Runs one pass now, unless the service is paused, disconnected or
    /// signed out.
    #[must_use]
    pub fn sync(&self, id: &str) -> (SyncState, Outcome) {
        let state = self.state(id);
        let (Some(service), Ok(host)) = (by_id(id), self.host()) else {
            return (state, Outcome::default());
        };
        // A manual sync skips the regular interval, but must respect backoff.
        if !state.due(Utc::now()) {
            return (state, Outcome::default());
        }
        let _turn = self
            .one_at_a_time
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Read again under the lock: a pass that just ended changed it.
        let mut state = self.state(id);
        if !state.due(Utc::now()) {
            return (state, Outcome::default());
        }
        let mut transport = WebTransport::new(host.clone(), self.site(service));
        let mut sink = QueueSink::new(&self.data_dir, id, configured_redaction(&self.config_dir));
        if sink.refresh_masks(service.info(), &state).is_err() {
            state.health = Health::Failed {
                message:
                    "Could not apply privacy settings to cached chats. Check available disk space."
                        .to_owned(),
            };
            return (state, Outcome::default());
        }
        let outcome = engine::run(
            service,
            &mut transport,
            &mut state,
            &mut sink,
            &SystemClock,
            Limits::default(),
            &mut Jitter::from_time(),
        );
        (state, outcome)
    }

    /// # Errors
    /// When the state cannot be written.
    pub fn set_paused(&self, id: &str, paused: bool) -> Result<SyncState, String> {
        let mut state = self.state(id);
        state.paused = paused;
        self.save(id, &state)?;
        Ok(state)
    }

    /// Deletes the stored session and forgets the service's progress. What
    /// was already fetched stays queued and archived.
    ///
    /// # Errors
    /// When the session could not be deleted.
    pub fn disconnect(&self, id: &str) -> Result<SyncState, String> {
        let service = by_id(id).ok_or("No such service")?;
        let _turn = self
            .one_at_a_time
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(host) = &self.host {
            host.forget(&self.site(service))?;
        }
        let dir = self.dir(id);
        dir.remove_web_data().map_err(|error| error.to_string())?;
        let state = SyncState::default();
        self.save(id, &state)?;
        Ok(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pass_is_scheduled_after_the_interval_and_only_when_due() {
        let now = Utc::now();
        let mut state = SyncState {
            connected: true,
            ..SyncState::default()
        };
        assert!(scheduled(&state, now));
        state.last_sync_at = Some(now - chrono::Duration::minutes(5));
        assert!(!scheduled(&state, now));
        state.last_sync_at = Some(now - chrono::Duration::hours(1));
        assert!(scheduled(&state, now));
        state.health = Health::Failed {
            message: "offline".to_owned(),
        };
        state.retry_at = Some(now + chrono::Duration::minutes(5));
        assert!(!scheduled(&state, now));
        assert!(scheduled(&state, now + chrono::Duration::minutes(5)));
        state.health = Health::NeedsSignIn;
        assert!(!scheduled(&state, now));
    }

    #[test]
    fn manual_sync_waits_out_provider_backoff_and_the_daily_cap() {
        let now = Utc::now();
        let mut state = SyncState {
            connected: true,
            day: Some(now.date_naive()),
            last_sync_at: Some(now),
            health: Health::Throttled {
                until: now + chrono::Duration::minutes(1),
            },
            ..SyncState::default()
        };
        assert!(!state.due(now));
        assert!(state.due(now + chrono::Duration::minutes(1)));
        state.health = Health::Capped;
        assert!(!state.due(now));
        assert!(state.due(now + chrono::Duration::days(1)));
    }

    #[test]
    fn without_a_web_view_nothing_connects_and_disconnect_still_forgets() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths {
            config_dir: temp.path().join("config"),
            data_dir: temp.path().join("data"),
            home: temp.path().join("home"),
        };
        let sync = AccountSync::new(&paths, None);
        assert!(!sync.available());
        assert!(sync.connect("chatgpt").is_err());
        let mut state = sync.state("claude");
        state.connected = true;
        state.known.insert("c".into(), "1".into());
        sync.save("claude", &state).unwrap();
        std::fs::create_dir_all(sync.dir("claude").web_data()).unwrap();

        let after = sync.disconnect("claude").unwrap();

        assert_eq!(after, SyncState::default());
        assert!(!sync.dir("claude").web_data().exists());
        assert_eq!(sync.state("claude"), SyncState::default());
    }
}
