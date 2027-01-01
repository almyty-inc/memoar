//! One sync, and one listener, at a time per data directory.
//!
//! Two `memoar sync` runs against the same queue both read the same pending
//! rows, both uploaded them, and both declared them in a manifest: every
//! artifact went over the wire twice, and a `sync --watch` started twice (a
//! login item and a terminal) did that on every cycle. SQLite's own locking
//! keeps the file consistent and does nothing about the duplicated work.
//!
//! Two listeners for one machine split its command channel between them, and
//! a conversion could land twice or race itself into the same files. The
//! desktop app runs one while it is open, so a `memoar listen` in a terminal
//! is told the app already has it, and the other way round.
//!
//! The lock is an OS file lock, so it is released when the process ends
//! however it ends, a crash or Ctrl-C included, and a stale lock file left
//! behind locks nothing.

use std::fs::{File, OpenOptions, TryLockError};

use crate::config::RuntimePaths;
use crate::error::AppError;

/// Held for as long as the sync or the listener runs. Dropping it releases
/// the lock.
pub(crate) struct HeldLock {
    _file: File,
}

pub(crate) type SyncLock = HeldLock;

/// What a lock guards: its files in the data directory and what the refusal
/// says.
struct Kind {
    stem: &'static str,
    what: &'static str,
    hint: &'static str,
}

const SYNC: Kind = Kind {
    stem: "sync",
    what: "memoar sync",
    hint: "Wait for it to finish, or stop it if it is a sync --watch, then retry. It is uploading the same queue, so nothing is lost by waiting.",
};

const LISTEN: Kind = Kind {
    stem: "listen",
    what: "memoar listener",
    hint: "It already receives the sessions sent to this computer. The desktop app runs one while it is open. Stop the other one first to run this one.",
};

pub(crate) fn acquire_sync_lock(paths: &RuntimePaths) -> Result<SyncLock, AppError> {
    acquire(paths, &SYNC)
}

pub(crate) fn acquire_listen_lock(paths: &RuntimePaths) -> Result<HeldLock, AppError> {
    acquire(paths, &LISTEN)
}

fn acquire(paths: &RuntimePaths, kind: &Kind) -> Result<HeldLock, AppError> {
    let path = paths.data_dir.join(format!("{}.lock", kind.stem));
    let holder_path = paths.data_dir.join(format!("{}.pid", kind.stem));
    crate::config::create_private_dir(&paths.data_dir)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .map_err(|error| {
            AppError::internal(format!("could not open {}: {error}", path.display()))
        })?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            let holder = std::fs::read_to_string(&holder_path).unwrap_or_default();
            let holder = holder.trim();
            let mut error = AppError::locked(if holder.is_empty() {
                format!(
                    "another {} is already running with this data directory",
                    kind.what
                )
            } else {
                format!(
                    "another {} (process {holder}) is already running with this data directory",
                    kind.what
                )
            });
            kind.hint.clone_into(&mut error.hint);
            return Err(error);
        }
        Err(TryLockError::Error(error)) => {
            return Err(AppError::internal(format!(
                "could not lock {}: {error}",
                path.display()
            )));
        }
    }
    // Who holds it, for the message the next one prints, in a file of its
    // own: Windows locks the bytes of a locked file against other handles,
    // so a note inside the lock file could not be read by the process that
    // needs it. Best effort, and only read while the lock is held.
    let _ = std::fs::write(&holder_path, std::process::id().to_string());
    Ok(HeldLock { _file: file })
}

/// Whether some process holds the sync lock now, and its process id when it
/// wrote one. This is how `status` knows a watch is alive without trusting a
/// file that a killed process could not clean up.
///
/// The probe takes the lock for as long as one system call, and lets go.
pub(crate) fn sync_holder(paths: &RuntimePaths) -> Option<Option<u32>> {
    holder(paths, &SYNC)
}

fn holder(paths: &RuntimePaths, kind: &Kind) -> Option<Option<u32>> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(paths.data_dir.join(format!("{}.lock", kind.stem)))
        .ok()?;
    match file.try_lock() {
        Ok(()) => None,
        Err(TryLockError::WouldBlock) => Some(
            std::fs::read_to_string(paths.data_dir.join(format!("{}.pid", kind.stem)))
                .ok()
                .and_then(|text| text.trim().parse().ok()),
        ),
        Err(TryLockError::Error(_)) => None,
    }
}

/// A desktop window and tray share one lease. Closing the window keeps the
/// tray running. Quitting or crashing releases the OS lock without cleanup.
const DESKTOP: Kind = Kind {
    stem: "desktop",
    what: "Memoar Desktop",
    hint: "Use the running Memoar window.",
};

const PAUSE: Kind = Kind {
    stem: "desktop-paused",
    what: "Memoar Desktop pause",
    hint: "Resume capture in Memoar Desktop.",
};

pub struct DesktopLease {
    pause: std::sync::Mutex<Option<HeldLock>>,
    _held: HeldLock,
}

impl DesktopLease {
    /// Let the CLI distinguish a deliberate pause from the idle interval
    /// between two captures. No stale flag survives an app crash.
    pub fn set_paused(&self, paths: &RuntimePaths, paused: bool) {
        let mut current = self
            .pause
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if paused && current.is_none() {
            // Every upload probes this lock right before its request, and a
            // probe holds it for one system call. Try past those moments.
            for _ in 0..100 {
                *current = acquire(paths, &PAUSE).ok();
                if current.is_some() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        } else if !paused {
            *current = None;
        }
    }
}

pub(crate) fn desktop_paused(paths: &RuntimePaths) -> bool {
    holder(paths, &PAUSE).is_some()
}

/// Register the desktop scheduler for this profile.
///
/// # Errors
/// Returns an error when another window already owns the scheduler.
pub fn desktop_lease(paths: &RuntimePaths) -> Result<DesktopLease, AppError> {
    acquire(paths, &DESKTOP).map(|held| DesktopLease {
        _held: held,
        pause: std::sync::Mutex::default(),
    })
}

pub(crate) fn desktop_active(paths: &RuntimePaths) -> bool {
    holder(paths, &DESKTOP).is_some()
}

pub(crate) fn capture_owner(paths: &RuntimePaths) -> Option<&'static str> {
    let desktop = holder(paths, &DESKTOP);
    match sync_holder(paths) {
        Some(Some(pid)) if desktop == Some(Some(pid)) => Some("desktop"),
        Some(_) => Some("cli"),
        None if desktop.is_some() => Some("desktop"),
        None => None,
    }
}
