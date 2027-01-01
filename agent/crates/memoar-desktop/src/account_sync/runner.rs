//! The blocking operations behind the Chat accounts page: connect, check,
//! sync, pause, disconnect. Each reads and writes the service's state on disk
//! and talks to the web view, so the window runs them on a background thread.
//!
//! One pass or check runs at a time for each service. Services do not wait
//! for one another: each has its own pacing and its own session.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::{DateTime, Utc};

use super::engine::{self, Outcome};
use super::pacing::{Jitter, Limits, SystemClock};
use super::service::{Service, SyncError};
use super::sink::{QueueSink, configured_redaction, discard_unsent};
use super::state::{Health, ServiceDir, SyncState};
use super::web::{Site, WebHost, WebTransport};
use super::{by_id, services};
use crate::paths::Paths;

pub struct AccountSync {
    data_dir: PathBuf,
    config_dir: PathBuf,
    host: Option<Arc<dyn WebHost>>,
    /// One per entry of `services()`, in the same order.
    turns: Vec<Mutex<()>>,
    unknown_turn: Mutex<()>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Verification {
    Startup,
    Connect,
    Window,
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

impl AccountSync {
    #[must_use]
    pub fn new(paths: &Paths, host: Option<Arc<dyn WebHost>>) -> Self {
        Self {
            data_dir: paths.data_dir.clone(),
            config_dir: paths.config_dir.clone(),
            host,
            turns: services().iter().map(|_| Mutex::new(())).collect(),
            unknown_turn: Mutex::new(()),
        }
    }

    /// Whether this system has a web view account sync can use.
    #[must_use]
    pub fn available(&self) -> bool {
        self.host.is_some()
    }

    /// The lock of one service. Each service has its own, so a long ChatGPT
    /// import no longer holds "Checking your Claude session…" until it ends.
    fn turn_of(&self, id: &str) -> &Mutex<()> {
        services()
            .iter()
            .position(|service| service.info().id == id)
            .and_then(|index| self.turns.get(index))
            .unwrap_or(&self.unknown_turn)
    }

    fn turn(&self, id: &str) -> MutexGuard<'_, ()> {
        self.turn_of(id)
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn dir(&self, id: &str) -> ServiceDir {
        ServiceDir::new(&self.data_dir, id)
    }

    #[must_use]
    pub fn state(&self, id: &str) -> SyncState {
        let mut state = self.dir(id).load();
        // Previous builds set connected before anyone had signed in.
        if state.health == Health::NeedsSignIn
            && state.known.is_empty()
            && state.last_sync_at.is_none()
        {
            state.connected = false;
        }
        state
    }

    /// Count only chats and attachments in this connection's checkpoint. Older versions of
    /// the same chat and files from a previous connection do not add to it.
    pub(crate) fn uploaded(&self, id: &str) -> Option<(usize, usize)> {
        let state = self.state(id);
        if !state.connected || (state.known.is_empty() && state.files.is_empty()) {
            return None;
        }
        let file = self.data_dir.join("queue.sqlite3");
        if !file.is_file() {
            return None;
        }
        let queue = memoar_daemon::OfflineQueue::open(&file).ok()?;
        let info = by_id(id)?.info();
        let paths = queue.uploaded_paths(info.source).ok()?;
        let attachments = queue.uploaded_paths(info.file_source).ok()?;
        let files = self.dir(id).files();
        let uploaded_files = state
            .files
            .values()
            .filter(|entry| {
                entry.status == super::files::FileStatus::Fetched
                    && attachments.contains(
                        files
                            .join(super::sink::stored_file_name(&entry.file.id))
                            .to_string_lossy()
                            .as_ref(),
                    )
            })
            .count();
        let dir = self.dir(id).conversations();
        Some((
            state
                .known
                .keys()
                .filter(|key| {
                    let path = dir.join(super::sink::file_name(key));
                    paths.contains(path.to_string_lossy().as_ref())
                })
                .count(),
            uploaded_files,
        ))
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

    /// Reuse a verified account before asking the person to sign in again.
    ///
    /// # Errors
    /// When the service could not be checked or its state could not be saved.
    pub fn connect(&self, id: &str) -> Result<SyncState, String> {
        let state = self.verify(id, Verification::Connect)?;
        if state.health == Health::NeedsSignIn {
            self.sign_in_window(id, true);
        }
        Ok(state)
    }

    pub(crate) fn sign_in_window(&self, id: &str, show: bool) {
        if let (Some(service), Some(host)) = (by_id(id), &self.host) {
            let site = self.site(service);
            if show {
                host.open_sign_in(&site);
            } else {
                host.close_sign_in(&site);
            }
        }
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
        self.verify(id, Verification::Startup)
            .unwrap_or_else(|_| self.state(id))
    }

    fn check_window(&self, id: &str) -> Result<SyncState, String> {
        self.verify(id, Verification::Window)
    }

    /// Keep polling off the UI timer. The engine can stop drawing while the
    /// separate provider window has focus or the tray app is hidden.
    pub(crate) fn wait_for_sign_in(
        &self,
        id: &str,
        interval: std::time::Duration,
    ) -> Result<SyncState, String> {
        loop {
            std::thread::sleep(interval);
            let state = self.check_window(id)?;
            if (state.connected && state.health == Health::Ok)
                || matches!(state.health, Health::Throttled { .. })
                || !self.sign_in_open(id)
            {
                return Ok(state);
            }
        }
    }

    fn verify(&self, id: &str, mode: Verification) -> Result<SyncState, String> {
        let service = by_id(id).ok_or("No such service")?;
        let host = self.host()?;
        let window = mode == Verification::Window;
        let requested = mode != Verification::Startup;
        // A long import must not block closing another provider's sign-in.
        let _turn = if window {
            let Ok(turn) = self.turn_of(id).try_lock() else {
                return Ok(self.state(id));
            };
            turn
        } else {
            self.turn(id)
        };
        // A sync may have entered a cooldown while we waited for the lock.
        let mut state = self.state(id);
        if matches!(state.health, Health::Throttled { until } if until > Utc::now()) {
            return Ok(state);
        }
        let site = self.site(service);
        if window && !host.sign_in_open(&site) {
            return Ok(state);
        }
        let mut transport = WebTransport::new(host.clone(), site.clone());
        let account = service.account(&mut transport);
        if window && !host.sign_in_open(&site) {
            return Ok(state);
        }
        match account {
            Ok(_) => {
                host.close_sign_in(&site);
                if requested && !state.connected {
                    // A new connection starts with nothing left by the last one.
                    discard_unsent(&self.data_dir, service.info())?;
                }
                if requested {
                    state.connected = true;
                    state.paused = false;
                }
                if requested || state.health == Health::NeedsSignIn {
                    state.health = Health::Ok;
                }
            }
            Err(SyncError::Throttled { retry_after }) => {
                state.health =
                    engine::throttle(&mut state, Utc::now(), Limits::default(), retry_after);
                if window {
                    host.close_sign_in(&site);
                }
            }
            Err(SyncError::SignedOut) if window => return Ok(state),
            Err(SyncError::SignedOut) => state.health = Health::NeedsSignIn,
            Err(error) => {
                if window {
                    host.close_sign_in(&site);
                }
                // Provider and WebKit errors do not establish that the account signed out.
                let reason = match error {
                    SyncError::Http(code) => format!("HTTP {code}"),
                    SyncError::Shape(_) => "unexpected account response".to_owned(),
                    _ => "connection interrupted".to_owned(),
                };
                return Err(format!(
                    "Could not verify {} ({reason}). Try connecting again.",
                    site.name
                ));
            }
        }
        self.save(id, &state)?;
        Ok(state)
    }

    /// Runs one pass now, unless the service is paused, disconnected or
    /// signed out.
    #[must_use]
    pub fn sync(&self, id: &str) -> (SyncState, Outcome) {
        self.sync_prefer(id, None)
    }

    pub(crate) fn sync_prefer(&self, id: &str, preferred: Option<String>) -> (SyncState, Outcome) {
        let state = self.state(id);
        let (Some(service), Ok(host)) = (by_id(id), self.host()) else {
            return (state, Outcome::default());
        };
        // A manual sync skips the regular interval, but must respect backoff.
        if !state.due(Utc::now()) {
            return (state, Outcome::default());
        }
        let _turn = self.turn(id);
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
        state.preferred_file = preferred;
        let outcome = engine::run(
            service,
            &mut transport,
            &mut state,
            &mut sink,
            &SystemClock,
            Limits::default(),
            &mut Jitter::from_time(),
        );
        state.preferred_file = None;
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
    /// the archive already acknowledged stays there. What is still queued is
    /// held from this moment, then discarded.
    ///
    /// # Errors
    /// When the session could not be deleted or the queue not cleared.
    pub fn disconnect(&self, id: &str) -> Result<SyncState, String> {
        let service = by_id(id).ok_or("No such service")?;
        let _turn = self.turn(id);
        if let Some(host) = &self.host {
            host.forget(&self.site(service))?;
        }
        let dir = self.dir(id);
        dir.remove_web_data().map_err(|error| error.to_string())?;
        // Saved first: the upload hold reads it before every request.
        let state = SyncState::default();
        self.save(id, &state)?;
        discard_unsent(&self.data_dir, service.info())?;
        Ok(state)
    }
}

#[cfg(test)]
#[path = "hold_tests.rs"]
mod hold_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_service_busy_does_not_hold_another() {
        let root = std::env::temp_dir().join("memoar-runner-turns");
        let paths = Paths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            home: root.clone(),
        };
        let sync = AccountSync::new(&paths, None);
        let importing = sync.turn("chatgpt");
        assert!(sync.turn_of("claude").try_lock().is_ok());
        assert!(sync.turn_of("chatgpt").try_lock().is_err());
        drop(importing);
        assert!(sync.turn_of("chatgpt").try_lock().is_ok());
    }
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
    fn sign_in_needs_confirmation_and_cancel_does_not_connect() {
        use super::super::service::{Request, Response, TransportError};
        use std::sync::atomic::{AtomicBool, Ordering};

        #[derive(Default)]
        struct Browser {
            open: AtomicBool,
            signed_in: AtomicBool,
            throttled: AtomicBool,
            opens: std::sync::atomic::AtomicUsize,
            requests: std::sync::atomic::AtomicUsize,
        }

        impl WebHost for Browser {
            fn open_sign_in(&self, _: &Site) {
                self.opens.fetch_add(1, Ordering::SeqCst);
                self.open.store(true, Ordering::SeqCst);
            }
            fn sign_in_open(&self, _: &Site) -> bool {
                self.open.load(Ordering::SeqCst)
            }
            fn close_sign_in(&self, _: &Site) {
                self.open.store(false, Ordering::SeqCst);
            }
            fn send(&self, _: &Site, _: &Request) -> Result<Response, TransportError> {
                self.requests.fetch_add(1, Ordering::SeqCst);
                Ok(Response {
                    status: if self.throttled.load(Ordering::SeqCst) {
                        429
                    } else if self.signed_in.load(Ordering::SeqCst) {
                        200
                    } else {
                        403
                    },
                    body: r#"[{"uuid":"test-org"}]"#.to_owned(),
                    retry_after: None,
                    content_type: None,
                })
            }
            fn release(&self, _: &Site) {}
            fn forget(&self, _: &Site) -> Result<(), String> {
                Ok(())
            }
        }

        let temp = tempfile::tempdir().unwrap();
        let paths = Paths {
            config_dir: temp.path().join("config"),
            data_dir: temp.path().join("data"),
            home: temp.path().join("home"),
        };
        let host = Arc::new(Browser::default());
        let sync = AccountSync::new(&paths, Some(host.clone()));
        let id = "claude";
        sync.save(
            id,
            &SyncState {
                connected: true,
                health: Health::NeedsSignIn,
                ..SyncState::default()
            },
        )
        .unwrap();
        assert!(!sync.connect(id).unwrap().connected);
        assert!(sync.sign_in_open(id));
        assert!(!sync.check_window(id).unwrap().connected);
        sync.sign_in_window(id, false);
        host.signed_in.store(true, Ordering::SeqCst);
        assert!(!sync.check_window(id).unwrap().connected);

        // A valid session must never reopen the provider's chat UI.
        let opens = host.opens.load(Ordering::SeqCst);
        assert!(sync.connect(id).unwrap().connected);
        assert_eq!(host.opens.load(Ordering::SeqCst), opens);
        assert!(!sync.sign_in_open(id));
        assert!(sync.state(id).connected);

        // A fresh login also completes without the main window driving a timer.
        host.signed_in.store(false, Ordering::SeqCst);
        assert_eq!(sync.connect(id).unwrap().health, Health::NeedsSignIn);
        host.signed_in.store(true, Ordering::SeqCst);
        let ready = sync
            .wait_for_sign_in(id, std::time::Duration::ZERO)
            .unwrap();
        assert!(ready.connected);
        assert_eq!(ready.health, Health::Ok);
        assert!(!sync.sign_in_open(id));

        // A 429 while verifying another sign-in stops the polling loop.
        host.throttled.store(true, Ordering::SeqCst);
        let limited = sync.connect(id).unwrap();
        assert!(matches!(limited.health, Health::Throttled { .. }));
        assert!(!sync.sign_in_open(id));
        let restarted = AccountSync::new(&paths, Some(host.clone()));
        let requests = host.requests.load(Ordering::SeqCst);
        assert_eq!(restarted.check(id), limited);
        assert_eq!(restarted.sync(id).1, Outcome::default());
        assert_eq!(host.requests.load(Ordering::SeqCst), requests);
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
