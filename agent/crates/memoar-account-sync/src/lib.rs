//! Account sync without I/O, shared by the desktop app and the browser
//! extension.
//!
//! A pass over one chat service is a [`machine::Machine`]: the host asks it
//! for the next [`machine::Action`] (fetch this request, wait this long, keep
//! this conversation, save this state), performs it, and feeds the answer
//! back. The desktop app drives it with its web view and its queue through
//! [`engine::run`]. The browser extension drives it from JavaScript, compiled
//! to WebAssembly by `memoar-account-sync-wasm`.
//!
//! The crate holds the verified service adapters ([`chatgpt`], [`claude`]),
//! the pass ([`engine`], [`inventory`], [`file_pass`]), pacing as pure logic
//! ([`pacing`]), the state kept between passes ([`state`]) and the masks
//! applied before upload ([`redaction`]).

pub mod chatgpt;
pub mod claude;
pub mod engine;
pub mod file_pass;
pub mod files;
pub mod inventory;
mod io;
pub mod machine;
pub mod mask;
pub mod pacing;
pub mod redaction;
mod secret_catalogue;
mod secret_url;
mod secret_value;
pub mod service;
pub mod state;

use std::time::Duration;

use service::Service;

/// How often a connected service is read again.
pub const PASS_INTERVAL: Duration = Duration::from_secs(30 * 60);

static VERIFIED: [&dyn Service; 2] = [&chatgpt::Chatgpt, &claude::Claude];

/// The services checked against a real account, which every host offers.
#[must_use]
pub fn verified_services() -> &'static [&'static dyn Service] {
    &VERIFIED
}

/// What kind of header a header script computes, for a host that cannot run
/// script text and runs its own copy of the known ones instead.
#[must_use]
pub fn header_kind(script: &str) -> Option<&'static str> {
    (script == chatgpt::HEADERS).then_some("chatgpt-bearer")
}

#[cfg(test)]
mod tests;
