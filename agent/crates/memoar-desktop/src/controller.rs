//! The window's state and the actions its controls start.
//!
//! Every action that reads the disk or the network runs on a blocking thread
//! (`blocking`) and hands its result back to the engine thread, which is the
//! only one that touches signals. The window never waits on the archive.

use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use nsh_core::storage::Storage;
use nsh_core::ui::prelude::*;

use crate::account::{self, Credentials};
use crate::capture::{self, LastRun, Redaction, State, Status};
use crate::failure::Failure;
use crate::paths::Paths;
use crate::schedule::{self, Gate, Mode};
use crate::setup_ctl::{Route, Setup};

/// Where the window keeps what it knows across restarts.
const LAST_RUN_KEY: &str = "memoar.desktop.lastRun";
const PAUSED_KEY: &str = "memoar.desktop.paused";
pub(crate) const WEB_URL_KEY: &str = "memoar.desktop.webUrl";
/// How often the status is read again, so "last capture" keeps its meaning
/// and a capture by the CLI on the same machine shows up.
const REFRESH: Duration = Duration::from_secs(15);

#[derive(Clone)]
struct Engine {
    paths: Paths,
    state: Arc<State>,
    lease: Option<Arc<memoar_cli::DesktopLease>>,
}

#[derive(Clone, Copy)]
pub(crate) struct Controller {
    owner: nsh_core::ui::Owner,
    engine: Stored<Option<Engine>>,
    /// `None` until the first read of this machine's configuration.
    pub status: Signal<Option<Status>>,
    pub busy: Signal<bool>,
    refresh_revision: Signal<u64>,
    refreshing: Signal<bool>,
    pub signing_in: Signal<bool>,
    pub sign_in_error: Signal<Option<Failure>>,
    pub paused: Signal<bool>,
    /// A failure of something other than capture: the browser, a setting.
    pub notice: Signal<Option<String>>,
    pub now: Signal<DateTime<Utc>>,
    /// The home directory could not be resolved, so there is nothing to run.
    pub fatal: Signal<Option<String>>,
    /// The web app's address when it differs from the API's origin.
    pub web_url: Signal<String>,
    /// Which screen of the signed-in window shows.
    pub route: Signal<Route>,
    /// The settings pages' state.
    pub setup: Setup,
    /// Account sync's services and its page.
    pub accounts: crate::account_sync::control::Accounts,
}

fn load_last_run() -> LastRun {
    Storage::get_item(LAST_RUN_KEY)
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

impl Controller {
    pub(crate) fn new() -> Self {
        let (engine, fatal) = match Paths::resolve() {
            Ok(paths) => {
                let state = Arc::new(State::with_last_run(load_last_run()));
                let lease = memoar_cli::desktop_lease(&paths.runtime())
                    .ok()
                    .map(Arc::new);
                (
                    Some(Engine {
                        paths,
                        state,
                        lease,
                    }),
                    None,
                )
            }
            Err(error) => (None, Some(error)),
        };
        let paused = signal(Storage::get_item(PAUSED_KEY).as_deref() == Some("true"));
        if let Some(engine) = &engine
            && let Some(lease) = &engine.lease
        {
            lease.set_paused(&engine.paths.runtime(), paused.get());
        }
        let status = signal(None);
        Self {
            owner: nsh_core::ui::Owner::current(),
            engine: stored(engine),
            status,
            busy: signal(false),
            refresh_revision: signal(0),
            refreshing: signal(false),
            signing_in: signal(false),
            sign_in_error: signal(None),
            paused,
            notice: signal(None),
            now: signal(Utc::now()),
            fatal: signal(fatal),
            web_url: signal(Storage::get_item(WEB_URL_KEY).unwrap_or_default()),
            route: signal(Route::Home),
            setup: Setup::new(),
            accounts: crate::account_sync::control::Accounts::new(paused, status),
        }
    }

    /// Runs `work` with this app's directories off the engine thread, and
    /// gives its result to `done` on it.
    pub(crate) fn work<R: Send + 'static>(
        self,
        work: impl FnOnce(&Paths) -> R + Send + 'static,
        done: impl FnOnce(R) + 'static,
    ) {
        // Setup actions can outlive the button that started them. Navigating
        // away unmounts the button and cancels work owned by that element.
        self.owner.run(|| {
            self.background(move |engine| work(&engine.paths), done);
        });
    }

    /// This app's directories, `None` when they could not be resolved.
    pub(crate) fn paths(self) -> Option<Paths> {
        self.engine.get().map(|engine| engine.paths)
    }

    pub(crate) fn gate(self) -> Gate {
        Gate {
            signed_in: self.status.get().is_some_and(|status| status.signed_in),
            paused: self.paused.get(),
            busy: self.busy.get() || self.external_sync(),
        }
    }

    pub(crate) fn external_sync(self) -> bool {
        self.status.get().is_some_and(|s| s.external_sync)
    }

    pub(crate) fn last_error(self) -> Option<Failure> {
        self.status.get().and_then(|status| status.last_error)
    }

    pub(crate) fn mode(self) -> Mode {
        schedule::mode(self.gate(), self.last_error().as_ref())
    }

    pub(crate) fn can_capture(self) -> bool {
        schedule::manual(self.gate(), self.last_error().as_ref())
    }

    /// Runs `work` off the engine thread and gives its result to `done` on it.
    fn background<R: Send + 'static>(
        self,
        work: impl FnOnce(&Engine) -> R + Send + 'static,
        done: impl FnOnce(R) + 'static,
    ) {
        let Some(engine) = self.engine.get() else {
            return;
        };
        spawn(async move {
            match blocking(move || work(&engine)).await {
                Ok(result) => done(result),
                Err(error) => {
                    self.refreshing.set(false);
                    self.busy.set(false);
                    self.signing_in.set(false);
                    self.notice
                        .set(Some(format!("A background task failed: {error}")));
                }
            }
        });
    }

    fn persist(self) {
        if let Some(engine) = self.engine.get()
            && let Ok(raw) = serde_json::to_string(&engine.state.last_run())
        {
            let _ = Storage::set_item(LAST_RUN_KEY, raw);
        }
    }

    /// Reads the status, captures if due, and keeps both going.
    pub(crate) fn start(self) {
        self.start_receiving();
        self.background(
            |engine| capture::status(&engine.paths, &engine.state),
            move |status| {
                self.status.set(Some(status));
                self.capture_if_due();
            },
        );
        spawn(async move {
            loop {
                timer(schedule::INTERVAL).await;
                self.capture_if_due();
            }
        });
        spawn(async move {
            loop {
                timer(REFRESH).await;
                self.now.set(Utc::now());
                if !self.refreshing.get() {
                    self.refresh();
                }
            }
        });
    }

    /// Long syncs still need progress. Only merge counts while a capture
    /// owns the final status, and discard reads overtaken by a newer one.
    pub(crate) fn refresh(self) {
        if self.signing_in.get() {
            return;
        }
        let busy = self.busy.get();
        let revision = self.refresh_revision.get().wrapping_add(1);
        self.refresh_revision.set(revision);
        self.refreshing.set(true);
        self.background(
            |engine| capture::status(&engine.paths, &engine.state),
            move |status| {
                if revision != self.refresh_revision.get() {
                    return;
                }
                self.refreshing.set(false);
                if busy != self.busy.get() {
                    return;
                }
                if busy {
                    if let Some(mut current) = self.status.get()
                        && status.machine_id.is_some()
                        && current.machine_id == status.machine_id
                        && status.queued.is_some()
                    {
                        current.queued = status.queued;
                        current.held = status.held;
                        current.retrying = status.retrying;
                        current.uploaded_total = status.uploaded_total;
                        current.stores = status.stores;
                        current.auto_sources = status.auto_sources;
                        current.agents = status.agents;
                        current.agent_uploads = status.agent_uploads;
                        self.status.set(Some(current));
                    }
                } else {
                    let takeover = self.external_sync() && !status.external_sync;
                    self.status.set(Some(status));
                    if takeover {
                        self.capture_if_due();
                    }
                }
            },
        );
    }

    pub(crate) fn can_sync(self) -> bool {
        self.can_capture() && !self.accounts.importing()
    }

    pub(crate) fn sync_all(self) {
        if self.can_sync() {
            self.capture();
            self.sync_accounts(true);
        }
    }

    fn sync_accounts(self, manual: bool) {
        self.accounts
            .round(std::rc::Rc::new(move || self.capture_if_due()), manual);
    }

    pub(crate) fn capture_if_due(self) {
        if schedule::automatic(self.gate(), self.last_error().as_ref()) {
            self.capture();
        }
    }

    pub(crate) fn capture(self) {
        if !self.can_capture() {
            return;
        }
        self.refreshing.set(false);
        self.refresh_revision
            .set(self.refresh_revision.get().wrapping_add(1));
        self.busy.set(true);
        // A successful login destroys the form. A capture started by that
        // form must still report completion, even if the screen changes.
        self.owner.run(|| {
            self.background(
                |engine| {
                    // The failure, if any, is kept in the state and comes back in
                    // the status read right after.
                    let _ =
                        capture::sync_now(&engine.paths, &engine.state, &Utc::now().to_rfc3339());
                    capture::status(&engine.paths, &engine.state)
                },
                move |status| {
                    self.status.set(Some(status));
                    self.now.set(Utc::now());
                    self.busy.set(false);
                    self.persist();
                },
            )
        });
    }

    /// Signs in. `web_url` is where the web app lives when the API does not
    /// serve it, kept on this machine only, and empty to derive it.
    pub(crate) fn sign_in(self, endpoint: String, credentials: Credentials, web_url: String) {
        if self.signing_in.get() {
            return;
        }
        self.signing_in.set(true);
        self.sign_in_error.set(None);
        self.background(
            move |engine| account::sign_in(&engine.paths, &engine.state, &endpoint, &credentials),
            move |result| {
                self.signing_in.set(false);
                match result {
                    Ok(status) => {
                        self.set_web_url(&web_url);
                        self.status.set(Some(status));
                        self.persist();
                        self.capture();
                    }
                    Err(failure) => self.sign_in_error.set(Some(failure)),
                }
            },
        );
    }

    pub(crate) fn sign_out(self) {
        self.sign_out_then(|| {});
    }

    /// Signs out, then runs `then` if that worked.
    pub(crate) fn sign_out_then(self, then: impl FnOnce() + 'static) {
        self.refreshing.set(false);
        self.refresh_revision
            .set(self.refresh_revision.get().wrapping_add(1));
        self.background(
            |engine| account::sign_out(&engine.paths, &engine.state),
            move |result| match result {
                Ok(status) => {
                    self.sign_in_error.set(None);
                    self.status.set(Some(status));
                    self.route.set(Route::Home);
                    self.persist();
                    then();
                }
                Err(failure) => self.notice.set(Some(failure.message)),
            },
        );
    }

    pub(crate) fn toggle_pause(self) {
        let paused = !self.paused.get();
        self.paused.set(paused);
        if let Some(engine) = self.engine.get()
            && let Some(lease) = &engine.lease
        {
            lease.set_paused(&engine.paths.runtime(), paused);
        }
        let _ = Storage::set_item(PAUSED_KEY, paused.to_string());
        if !paused {
            self.capture_if_due();
            self.sync_accounts(false);
        }
    }

    pub(crate) fn set_redaction(self, redaction: Redaction) {
        self.background(
            move |engine| capture::set_redaction(&engine.paths, &engine.state, redaction),
            move |result| match result {
                Ok(status) => self.status.set(Some(status)),
                Err(failure) => self.notice.set(Some(failure.message)),
            },
        );
    }
}
