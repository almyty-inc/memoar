//! One sync pass for one service. The pass is the shared step machine in
//! `memoar-account-sync`. This app drives it through `run` with its web view
//! as the transport, its queue as the sink and the system clock.

pub use memoar_account_sync::engine::*;

#[cfg(test)]
#[allow(unused_imports)]
use {
    memoar_account_sync::file_pass,
    super::files::Download,
    super::pacing::{Clock, Jitter, Limits},
    super::service::{Service, ServiceInfo, Summary, SyncError, Transport},
    super::state::{Health, SyncState},
};

#[cfg(test)]
#[path = "engine_tests.rs"]
mod tests;
