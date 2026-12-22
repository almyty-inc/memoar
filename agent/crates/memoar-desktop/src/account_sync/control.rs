//! The Chat accounts page's state and the actions its controls start.
//!
//! Like the controller: every action that reads the disk or talks to a web
//! view runs on a blocking thread and hands its result back to the engine
//! thread, the only one that touches signals.

use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use nsh_core::ui::prelude::*;

use super::runner::{AccountSync, scheduled};
use super::state::{Health, SyncState};
use super::{services, web};
use crate::paths::Paths;

/// How often the schedule is looked at. A pass runs only when one is due.
const TICK: Duration = Duration::from_secs(60);
/// How often an open sign-in window is asked whether the person signed in.
const SIGN_IN_POLL: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Activity {
    Idle,
    SigningIn,
    Importing,
    Updating,
}

/// One service as the page and the tray show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceView {
    pub id: &'static str,
    pub name: &'static str,
    pub state: SyncState,
    pub(crate) activity: Activity,
    pub(crate) result: Option<String>,
    pub(crate) uploaded: Option<usize>,
}

#[derive(Clone, Copy)]
pub(crate) struct Accounts {
    sync: Stored<Option<Arc<AccountSync>>>,
    pub views: Signal<Vec<ServiceView>>,
    pub notice: Signal<Option<String>>,
    /// A scheduled round over every service is running.
    round: Signal<bool>,
}

// Older versions recorded a failed session refresh as a logout. Probe the
// existing profile once at startup without presenting a sign-in window.
fn recheck_session(state: &SyncState) -> bool {
    state.connected
        && !state.paused
        && state.health == Health::NeedsSignIn
        && (!state.known.is_empty() || state.last_sync_at.is_some())
}

fn initial() -> Vec<ServiceView> {
    services()
        .iter()
        .map(|service| ServiceView {
            id: service.info().id,
            name: service.info().name,
            state: SyncState::default(),
            activity: Activity::Idle,
            result: None,
            uploaded: None,
        })
        .collect()
}

impl Accounts {
    pub(crate) fn new() -> Self {
        let sync = Paths::resolve()
            .ok()
            .map(|paths| Arc::new(AccountSync::new(&paths, web::host())));
        Self {
            sync: stored(sync),
            views: signal(initial()),
            notice: signal(None),
            round: signal(false),
        }
    }

    /// Whether this system has a web view to sign in with.
    pub(crate) fn available(self) -> bool {
        self.sync.get().is_some_and(|sync| sync.available())
    }

    fn update(self, id: &str, change: impl FnOnce(&mut ServiceView)) {
        let mut views = self.views.get();
        if let Some(view) = views.iter_mut().find(|view| view.id == id) {
            change(view);
        }
        self.views.set(views);
    }

    fn set_state(self, id: &str, state: SyncState) {
        self.update(id, |view| {
            if !state.connected {
                view.uploaded = None;
            }
            view.state = state;
            view.activity = Activity::Idle;
        });
    }

    /// Runs `work` for service `id` off the engine thread, marking it busy.
    fn run<R: Send + 'static>(
        self,
        id: &'static str,
        activity: Activity,
        work: impl FnOnce(&AccountSync) -> R + Send + 'static,
        done: impl FnOnce(R) + 'static,
    ) {
        let Some(sync) = self.sync.get() else {
            return;
        };
        if self
            .views
            .get()
            .iter()
            .any(|v| v.id == id && v.activity != Activity::Idle)
        {
            return;
        }
        self.update(id, |view| {
            view.activity = activity;
            view.result = None;
        });
        if activity == Activity::Importing {
            self.track_progress(id, sync.clone());
        }
        spawn(async move {
            match blocking(move || work(&sync)).await {
                Ok(result) => done(result),
                Err(error) => {
                    self.update(id, |view| view.activity = Activity::Idle);
                    self.notice
                        .set(Some(format!("A background task failed: {error}")));
                }
            }
        });
    }

    /// Reads every service's state, then keeps the schedule.
    /// `fetched` runs after a pass that queued conversations, to upload them.
    pub(crate) fn start(self, fetched: Rc<dyn Fn()>) {
        let Some(sync) = self.sync.get() else {
            return;
        };
        let monitor = sync.clone();
        spawn(async move {
            loop {
                let reader = monitor.clone();
                if let Ok(counts) = blocking(move || {
                    services()
                        .iter()
                        .map(|s| {
                            let id = s.info().id;
                            (id, reader.uploaded(id))
                        })
                        .collect::<Vec<_>>()
                })
                .await
                {
                    for (id, uploaded) in counts {
                        if self
                            .views
                            .get()
                            .iter()
                            .any(|v| v.id == id && v.uploaded != uploaded)
                        {
                            self.update(id, |v| v.uploaded = uploaded);
                        }
                    }
                }
                timer(Duration::from_secs(15)).await;
            }
        });
        spawn(async move {
            let states = blocking(move || {
                services()
                    .iter()
                    .map(|service| (service.info().id, sync.state(service.info().id)))
                    .collect::<Vec<_>>()
            })
            .await;
            if let Ok(states) = states {
                for (id, state) in states {
                    if self
                        .views
                        .get()
                        .iter()
                        .any(|v| v.id == id && v.activity != Activity::Idle)
                    {
                        continue;
                    }
                    let recheck = recheck_session(&state);
                    self.set_state(id, state);
                    if recheck {
                        let notify = fetched.clone();
                        self.run(
                            id,
                            Activity::Updating,
                            move |sync| sync.check(id),
                            move |state| {
                                self.set_state(id, state);
                                self.round(notify);
                            },
                        );
                    }
                }
            }
            loop {
                self.round(fetched.clone());
                timer(TICK).await;
            }
        });
    }

    /// One pass for every service that is due, one after the other.
    fn round(self, fetched: Rc<dyn Fn()>) {
        let now = Utc::now();
        let due: Vec<&'static str> = self
            .views
            .get()
            .iter()
            .filter(|view| view.activity == Activity::Idle && scheduled(&view.state, now))
            .map(|view| view.id)
            .collect();
        if due.is_empty() || self.round.get() {
            return;
        }
        let Some(sync) = self.sync.get() else {
            return;
        };
        self.round.set(true);
        spawn(async move {
            for id in due {
                if !self.views.get().iter().any(|v| {
                    v.id == id && v.activity == Activity::Idle && scheduled(&v.state, Utc::now())
                }) {
                    continue;
                }
                self.update(id, |view| {
                    view.activity = Activity::Importing;
                    view.result = None;
                });
                self.track_progress(id, sync.clone());
                let worker = sync.clone();
                match blocking(move || worker.sync(id)).await {
                    Ok((state, outcome)) => {
                        self.set_state(id, state);
                        if outcome.fetched > 0 {
                            fetched();
                        }
                    }
                    Err(_) => {
                        self.update(id, |view| view.activity = Activity::Idle);
                        self.notice
                            .set(Some("Chat sync stopped. Try again.".to_owned()));
                    }
                }
            }
            self.round.set(false);
        });
    }

    /// The importer checkpoints after each chat. Follow those checkpoints
    /// without touching WebKit or waiting for the whole import to finish.
    fn track_progress(self, id: &'static str, sync: Arc<AccountSync>) {
        spawn(async move {
            loop {
                timer(Duration::from_secs(3)).await;
                if !self
                    .views
                    .get()
                    .iter()
                    .any(|v| v.id == id && v.activity == Activity::Importing)
                {
                    return;
                }
                let reader = sync.clone();
                if let Ok(state) = blocking(move || reader.state(id)).await {
                    self.update(id, |view| {
                        if view.activity == Activity::Importing
                            && state.known.len() > view.state.known.len()
                        {
                            view.state.known = state.known;
                        }
                    });
                }
            }
        });
    }

    /// Connects `id`: opens its sign-in window and watches for the sign-in.
    pub(crate) fn connect(self, id: &'static str, fetched: Rc<dyn Fn()>) {
        self.notice.set(None);
        self.run(
            id,
            Activity::SigningIn,
            move |sync| sync.connect(id),
            move |result| match result {
                Ok(state) => {
                    self.update(id, |view| view.state = state);
                    self.watch_sign_in(id, fetched);
                }
                Err(message) => {
                    self.update(id, |view| view.activity = Activity::Idle);
                    self.notice.set(Some(message));
                }
            },
        );
    }

    pub(crate) fn sign_in_window(self, id: &'static str, show: bool) {
        if let Some(sync) = self.sync.get() {
            sync.sign_in_window(id, show);
            if !show {
                self.update(id, |view| view.activity = Activity::Updating);
            }
        }
    }

    /// Asks every few seconds whether the person signed in, until they did or
    /// closed the window.
    fn watch_sign_in(self, id: &'static str, fetched: Rc<dyn Fn()>) {
        let Some(sync) = self.sync.get() else {
            return;
        };
        spawn(async move {
            loop {
                timer(SIGN_IN_POLL).await;
                let probe = sync.clone();
                let Ok((state, open)) =
                    blocking(move || (probe.check_window(id), probe.sign_in_open(id))).await
                else {
                    self.update(id, |view| view.activity = Activity::Idle);
                    self.notice
                        .set(Some("Could not check sign-in. Try again.".to_owned()));
                    return;
                };
                if state.connected && state.health == Health::Ok {
                    self.set_state(id, state);
                    self.sync_now(id, fetched);
                    return;
                }
                if !open {
                    self.set_state(id, state);
                    self.notice.set(None);
                    return;
                }
            }
        });
    }

    pub(crate) fn sync_now(self, id: &'static str, fetched: Rc<dyn Fn()>) {
        self.run(
            id,
            Activity::Importing,
            move |sync| sync.sync(id),
            move |(state, outcome)| {
                let message = sync_result(&state, outcome.fetched);
                self.set_state(id, state);
                self.update(id, |view| view.result = message);
                if outcome.fetched > 0 {
                    fetched();
                }
            },
        );
    }

    pub(crate) fn toggle_pause(self, id: &'static str) {
        let paused = self
            .views
            .get()
            .iter()
            .any(|view| view.id == id && view.state.paused);
        self.run(
            id,
            Activity::Updating,
            move |sync| sync.set_paused(id, !paused),
            move |result| {
                self.settle(id, result);
            },
        );
    }

    pub(crate) fn disconnect(self, id: &'static str) {
        self.run(
            id,
            Activity::Updating,
            move |sync| sync.disconnect(id),
            move |result| {
                self.settle(id, result);
            },
        );
    }

    fn settle(self, id: &'static str, result: Result<SyncState, String>) {
        match result {
            Ok(state) => self.set_state(id, state),
            Err(message) => {
                self.update(id, |view| view.activity = Activity::Idle);
                self.notice.set(Some(message));
            }
        }
    }
}

fn sync_result(state: &SyncState, fetched: u32) -> Option<String> {
    if !state.connected || state.paused || state.health != Health::Ok {
        return None;
    }
    Some(if state.skipped > 0 {
        format!("Skipped {} chats. Memoar will try again.", state.skipped)
    } else if fetched == 0 && state.backfilled {
        "No new chats.".to_owned()
    } else if fetched == 0 {
        "More chats will be checked on the next sync.".to_owned()
    } else {
        format!(
            "{} queued for upload.",
            super::status::chats(fetched as usize)?
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_recheck_previously_active_connections() {
        let mut state = SyncState {
            connected: true,
            health: Health::NeedsSignIn,
            ..SyncState::default()
        };
        assert!(!recheck_session(&state));
        state.known.insert("id".into(), "stamp".into());
        assert!(recheck_session(&state));
        state.paused = true;
        assert!(!recheck_session(&state));
        state.paused = false;
        state.connected = false;
        assert!(!recheck_session(&state));
        state.connected = true;
        state.health = Health::Capped;
        assert!(!recheck_session(&state));
    }

    #[test]
    fn a_manual_sync_reports_no_changes_or_queued_chats_only_after_success() {
        let mut state = SyncState {
            connected: true,
            backfilled: true,
            ..SyncState::default()
        };
        assert_eq!(sync_result(&state, 0).as_deref(), Some("No new chats."));
        assert_eq!(
            sync_result(&state, 1).as_deref(),
            Some("1 chat queued for upload.")
        );
        state.health = Health::NeedsSignIn;
        assert_eq!(sync_result(&state, 0), None);
    }
}
