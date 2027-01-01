//! What may not be uploaded right now, asked again before every request.
//!
//! Three things hold uploads back, and every upload path reads them here:
//! a pause in Memoar Desktop holds everything, a turned-off source holds its
//! rows, and a chat account that is paused or disconnected in Desktop holds
//! its chats and attachments. Held rows stay queued as they are.

use memoar_daemon::Hold;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;

use crate::chats::Provider;
use crate::config::{Config, RuntimePaths, load_config};
use crate::error::AppError;

pub(crate) fn upload_hold(paths: &RuntimePaths) -> Result<Hold, AppError> {
    if crate::lock::desktop_paused(paths) {
        return Ok(Hold::everything());
    }
    Ok(held_sources(paths, &load_config(paths)?).into())
}

/// Turned-off sources and the sources of held chat accounts.
pub(crate) fn held_sources(paths: &RuntimePaths, config: &Config) -> HashSet<String> {
    let mut held = config.blocked_sources();
    for provider in Provider::ALL {
        if account_held(paths, provider.id()) {
            held.insert(format!("{}-web", provider.id()));
            held.insert(format!("{}-web-file", provider.id()));
        }
    }
    held
}

/// A chat account Desktop never connected has no state and nothing to hold.
/// One that is paused or disconnected is held, and so is one whose state
/// cannot be read, because sending is what cannot be taken back.
fn account_held(paths: &RuntimePaths, id: &str) -> bool {
    let file = paths
        .data_dir
        .join("account-sync")
        .join(id)
        .join("state.json");
    let state: Value = match fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
        Err(_) => Value::Null,
    };
    state["connected"] != Value::Bool(true) || state["paused"] == Value::Bool(true)
}

/// What a sync run while Desktop is paused answers, before it sends anything.
pub(crate) fn refuse_if_paused(paths: &RuntimePaths) -> Result<(), AppError> {
    if crate::lock::desktop_paused(paths) {
        return Err(AppError::paused(
            "Memoar Desktop has paused syncing, so nothing was sent.",
        ));
    }
    Ok(())
}
