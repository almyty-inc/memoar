//! The settings pages' state and the actions their controls start.
//!
//! Like the rest of the controller, every action runs the CLI on a blocking
//! thread and hands the result back to the engine thread.

use std::path::{Path, PathBuf};
use std::time::Duration;

use nsh_core::storage::Storage;
use nsh_core::ui::prelude::*;

use crate::controller::Controller;
use crate::setup::agents::{self, AgentRow, Plan};
use crate::setup::checkup::{self, Checkup};
use crate::setup::program;
use crate::setup::receive::{Receiving, receiver};
use crate::setup::rules::{self, Change, Rules};
use crate::setup::sources::{self, SourceRow};

/// Whether the person wants this computer to receive sessions.
const RECEIVE_KEY: &str = "memoar.desktop.receive";
/// How often the listener's state is read into the window.
const RECEIVE_POLL: Duration = Duration::from_secs(1);

/// The screens of the signed-in window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Route {
    Home,
    ChatAccounts,
    AddAccount,
    AccountDetails(&'static str),
    Menu,
    Server,
    Agents,
    Sources,
    Privacy,
    Rules,
    Receive,
    Checkup,
}

impl Route {
    pub fn is_accounts(self) -> bool {
        matches!(
            self,
            Self::ChatAccounts | Self::AddAccount | Self::AccountDetails(_)
        )
    }
}

/// A page's data: on its way, there, or why it is not.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Loaded<T> {
    Loading,
    Ready(T),
    Failed(String),
}

impl<T> Loaded<T> {
    fn of(result: Result<T, String>) -> Self {
        result.map_or_else(Self::Failed, Self::Ready)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Setup {
    /// The `memoar` command agents start: `None` until looked for.
    pub program: Signal<Option<Option<PathBuf>>>,
    pub agents: Signal<Loaded<Vec<AgentRow>>>,
    /// A change shown before it is applied.
    pub plan: Signal<Option<Plan>>,
    pub sources: Signal<Loaded<Vec<SourceRow>>>,
    source_revision: Signal<u64>,
    pub rules: Signal<Loaded<Rules>>,
    /// `None` until the checks are run.
    pub checkup: Signal<Option<Loaded<Checkup>>>,
    pub receive_on: Signal<bool>,
    pub receiving: Signal<Receiving>,
    /// The last server check: what answered, or why nothing did.
    pub found: Signal<Option<Result<crate::server::Found, String>>>,
    pub working: Signal<bool>,
    pub sources_from_home: Signal<bool>,
    /// What the last change did, in a sentence.
    pub outcome: Signal<Option<String>>,
    pub problem: Signal<Option<String>>,
}

impl Setup {
    pub(crate) fn new() -> Self {
        Self {
            program: signal(None),
            agents: signal(Loaded::Loading),
            plan: signal(None),
            sources: signal(Loaded::Loading),
            source_revision: signal(0),
            rules: signal(Loaded::Loading),
            checkup: signal(None),
            receive_on: signal(Storage::get_item(RECEIVE_KEY).as_deref() != Some("false")),
            receiving: signal(Receiving::Off),
            found: signal(None),
            working: signal(false),
            sources_from_home: signal(false),
            outcome: signal(None),
            problem: signal(None),
        }
    }
}

/// What agents are given to start when no `memoar` command was found, so
/// the list still shows. Nothing is written with it.
const PLACEHOLDER: &str = "memoar";

impl Controller {
    /// Shows `route`, loading what it shows.
    pub(crate) fn open(self, route: Route) {
        let setup = self.setup;
        setup.outcome.set(None);
        setup.problem.set(None);
        setup.plan.set(None);
        setup.found.set(None);
        if route == Route::Sources {
            setup.sources_from_home.set(self.route.get() == Route::Home);
        }
        self.route.set(route);
        match route {
            Route::Agents => self.load_agents(),
            Route::Sources => self.load_sources(),
            Route::Rules => self.load_rules(),
            _ => {}
        }
    }

    fn finish(self, outcome: Result<String, String>) {
        let setup = self.setup;
        setup.working.set(false);
        match outcome {
            Ok(said) => setup.outcome.set(Some(said)),
            Err(why) => setup.problem.set(Some(why)),
        }
    }

    pub(crate) fn load_agents(self) {
        let setup = self.setup;
        self.work(
            |paths| {
                let found = program::find();
                let shown = found.clone().unwrap_or_else(|| PLACEHOLDER.into());
                (found, agents::list(paths, &shown))
            },
            move |(found, rows)| {
                setup.program.set(Some(found));
                setup.agents.set(Loaded::of(rows));
            },
        );
    }

    fn found_program(self) -> Option<PathBuf> {
        self.setup.program.get().flatten()
    }

    /// Works out what connecting or disconnecting `ids` changes, to show it.
    pub(crate) fn plan_agents(self, ids: Vec<String>, connect: bool) {
        let Some(program) = self.found_program() else {
            return;
        };
        let setup = self.setup;
        let updating = connect
            && matches!(setup.agents.get(), Loaded::Ready(rows) if ids.iter().all(|id|rows.iter().any(|row| row.id==*id && row.link==agents::Link::Outdated)));
        setup.working.set(true);
        setup.outcome.set(None);
        setup.problem.set(None);
        self.work(
            move |paths| {
                agents::plan(paths, &program, &ids, connect).map(|plan| Plan { updating, ..plan })
            },
            move |plan| {
                setup.working.set(false);
                match plan {
                    Ok(plan) => setup.plan.set(Some(plan)),
                    Err(why) => setup.problem.set(Some(why)),
                }
            },
        );
    }

    pub(crate) fn apply_plan(self) {
        let (Some(program), Some(plan)) = (self.found_program(), self.setup.plan.get()) else {
            return;
        };
        self.setup.working.set(true);
        self.work(
            move |paths| agents::apply(paths, Path::new(&program), &plan),
            move |done| {
                self.finish(done.map(|plan| plan.outcome()));
                self.setup.plan.set(None);
                self.load_agents();
            },
        );
    }

    pub(crate) fn load_sources(self) {
        let setup = self.setup;
        // A later visit or a successful toggle supersedes this scan.
        let revision = setup.source_revision.get().wrapping_add(1);
        setup.source_revision.set(revision);
        if matches!(setup.sources.get(), Loaded::Failed(_)) {
            setup.sources.set(Loaded::Loading);
        }
        self.work(sources::list, move |rows| {
            if setup.source_revision.get() == revision {
                setup.sources.set(Loaded::of(rows));
            }
        });
    }

    pub(crate) fn set_source(self, id: String, on: bool, name: String) {
        let setup = self.setup;
        if setup.working.get() {
            return;
        }
        setup.problem.set(None);
        setup.outcome.set(None);
        setup.working.set(true);
        let auto = id == "auto";
        self.work(
            move |paths| sources::set(paths, &id, on),
            move |result| match result {
                Ok((rows, note)) => {
                    let verb = if on { "Turned on" } else { "Turned off" };
                    let said = format!("{verb} {name}.");
                    if let Some(mut status) = self.status.get() {
                        status.stores = Some(rows.clone());
                        if auto {
                            status.auto_sources = Some(on);
                        }
                        self.status.set(Some(status));
                    }
                    self.finish(Ok(
                        note.map_or(said.clone(), |note| format!("{said} {note}"))
                    ));
                    setup
                        .source_revision
                        .set(setup.source_revision.get().wrapping_add(1));
                    setup.sources.set(Loaded::Ready(rows));
                    self.refresh();
                }
                Err(why) => self.finish(Err(why)),
            },
        );
    }

    pub(crate) fn load_rules(self) {
        let setup = self.setup;
        self.work(rules::read, move |result| {
            setup.rules.set(Loaded::of(result));
        });
    }

    pub(crate) fn change_rules(self, change: Change) {
        let setup = self.setup;
        setup.working.set(true);
        self.work(
            move |paths| rules::change(paths, &change),
            move |result| match result {
                Ok(rules) => {
                    // Done before the page is drawn again, so the controls
                    // it draws start enabled.
                    self.finish(Ok("Saved. This applies from the next capture.".to_owned()));
                    setup.rules.set(Loaded::Ready(rules));
                }
                Err(why) => self.finish(Err(why)),
            },
        );
    }

    pub(crate) fn run_checkup(self) {
        let setup = self.setup;
        setup.checkup.set(Some(Loaded::Loading));
        self.work(checkup::run_checks, move |result| {
            setup.checkup.set(Some(Loaded::of(result)));
        });
    }

    /// Starts the listener when it is wanted, and keeps its state in view.
    pub(crate) fn start_receiving(self) {
        let setup = self.setup;
        if let Some(paths) = self.paths() {
            receiver().set(setup.receive_on.get_untracked(), &paths);
        }
        spawn(async move {
            loop {
                setup.receiving.set(receiver().state());
                timer(RECEIVE_POLL).await;
            }
        });
    }

    pub(crate) fn set_receive(self, on: bool) {
        let setup = self.setup;
        setup.receive_on.set(on);
        let _ = Storage::set_item(RECEIVE_KEY, on.to_string());
        if let Some(paths) = self.paths() {
            receiver().set(on, &paths);
        }
        setup.receiving.set(receiver().state());
    }
}
