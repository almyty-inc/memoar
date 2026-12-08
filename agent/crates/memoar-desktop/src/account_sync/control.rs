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

/// One service as the page and the tray show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceView {
    pub id: &'static str,
    pub name: &'static str,
    pub state: SyncState,
    /// A pass, check or disconnect is running for it.
    pub busy: bool,
}

#[derive(Clone, Copy)]
pub(crate) struct Accounts {
    sync: Stored<Option<Arc<AccountSync>>>,
    pub views: Signal<Vec<ServiceView>>,
    /// The page is showing.
    pub open: Signal<bool>,
    pub notice: Signal<Option<String>>,
    /// A scheduled round over every service is running.
    round: Signal<bool>,
}

fn initial() -> Vec<ServiceView> {
    services()
        .iter()
        .map(|service| ServiceView {
            id: service.info().id,
            name: service.info().name,
            state: SyncState::default(),
            busy: false,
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
            open: signal(false),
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
            view.state = state;
            view.busy = false;
        });
    }

    /// Runs `work` for service `id` off the engine thread, marking it busy.
    fn run<R: Send + 'static>(
        self,
        id: &'static str,
        work: impl FnOnce(&AccountSync) -> R + Send + 'static,
        done: impl FnOnce(R) + 'static,
    ) {
        let Some(sync) = self.sync.get() else {
            return;
        };
        self.update(id, |view| view.busy = true);
        spawn(async move {
            match blocking(move || work(&sync)).await {
                Ok(result) => done(result),
                Err(error) => {
                    self.update(id, |view| view.busy = false);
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
                    self.set_state(id, state);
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
            .filter(|view| !view.busy && scheduled(&view.state, now))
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
            let ran = blocking(move || {
                due.into_iter()
                    .map(|id| (id, sync.sync(id)))
                    .collect::<Vec<_>>()
            })
            .await;
            self.round.set(false);
            let mut any = false;
            for (id, (state, outcome)) in ran.unwrap_or_default() {
                any |= outcome.fetched > 0;
                self.set_state(id, state);
            }
            if any {
                fetched();
            }
        });
    }

    /// Connects `id`: opens its sign-in window and watches for the sign-in.
    pub(crate) fn connect(self, id: &'static str, fetched: Rc<dyn Fn()>) {
        self.notice.set(None);
        self.run(
            id,
            move |sync| sync.connect(id),
            move |result| match result {
                Ok(state) => {
                    self.set_state(id, state);
                    self.watch_sign_in(id, fetched);
                }
                Err(message) => {
                    self.update(id, |view| view.busy = false);
                    self.notice.set(Some(message));
                }
            },
        );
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
                    blocking(move || (probe.check(id), probe.sign_in_open(id))).await
                else {
                    return;
                };
                let signed_in = state.health != Health::NeedsSignIn;
                self.set_state(id, state);
                if signed_in {
                    self.sync_now(id, fetched);
                    return;
                }
                if !open {
                    return;
                }
            }
        });
    }

    pub(crate) fn sync_now(self, id: &'static str, fetched: Rc<dyn Fn()>) {
        self.run(
            id,
            move |sync| sync.sync(id),
            move |(state, outcome)| {
                self.set_state(id, state);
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
            move |sync| sync.set_paused(id, !paused),
            move |result| {
                self.settle(id, result);
            },
        );
    }

    pub(crate) fn disconnect(self, id: &'static str) {
        self.run(
            id,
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
                self.update(id, |view| view.busy = false);
                self.notice.set(Some(message));
            }
        }
    }

    /// The status line of every connected service, for the tray.
    pub(crate) fn lines(self) -> Vec<String> {
        let now = Utc::now();
        self.views
            .get()
            .iter()
            .filter(|view| view.state.connected)
            .map(|view| super::status::line(view.name, &view.state, now))
            .collect()
    }
}
