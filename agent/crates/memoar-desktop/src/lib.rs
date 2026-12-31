//! The Memoar desktop application.
//!
//! What it is for: capturing this machine's coding sessions without anyone
//! having to use a command-line tool. It signs in, registers the machine,
//! captures on a timer, and shows what it has done. Reading the archive stays
//! in the web application, which this can open. Duplicating it here would be
//! two archives to keep true.
//!
//! The window is native on every desktop, drawn by NSH: AppKit on macOS, GTK 4
//! on Linux and Win32 on Windows. `nsh.json` names [`App`] as the root, which
//! `nsh test`, `nsh run` and `nsh package` mount, and `src/main.rs` mounts it
//! for `cargo run`.
//!
//! The app lives next to the clock ([`tray`]): an icon that says whether this
//! machine is up to date, syncing, paused or in trouble, with a short menu.
//!
//! Settings ([`setup`]) cover what a person sets up on their own computer
//! with the CLI: the server, connecting agents, sources, masking, capture
//! rules, receiving sessions sent here, and a check of the whole setup.
//! Closing the window leaves it running there. The first launch shows the
//! window for sign-in, and later launches start in the tray.

pub mod account;
pub mod account_sync;
pub mod autostart;
pub mod browser;
pub mod capture;
mod controller;
pub mod failure;
mod fields;
pub mod paths;
pub mod schedule;
pub mod server;
mod server_ctl;
pub mod setup;
mod setup_ctl;
pub mod tally;
pub mod tray;
mod tray_link;
mod ui;
pub mod words;

use nsh_core::ui::prelude::*;

pub use account::Credentials;
pub use capture::{LastRun, Redaction, State, Status};
pub use failure::{Failure, FailureKind};
pub use paths::Paths;

/// The app's UI set (`nsh.json` `"rust"`), with the files in `assets/`: the
/// fonts, which the engine registers before the first render.
#[native_module("memoar-desktop/native")]
fn native(registry: &mut Registry) {
    registry.register::<App>();
    registry.assets(assets!());
}

/// The fonts in `assets/fonts`, for a runner that does not load the UI set's
/// assets (`src/main.rs`): Manrope and JetBrains Mono.
#[must_use]
pub fn fonts() -> [&'static [u8]; 2] {
    [ui::brand::MANROPE_TTF, ui::brand::MONO_TTF]
}

/// The application's root component.
#[component]
pub fn App() -> impl IntoElement {
    let ctl = controller::Controller::new();
    ctl.start();
    // Conversations a pass queued go up with the next capture.
    ctl.accounts
        .start(std::rc::Rc::new(move || ctl.capture_if_due()));
    tray_link::attach(ctl);
    ui::root(ctl)
}
