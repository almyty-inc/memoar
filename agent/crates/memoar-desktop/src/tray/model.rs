//! What the tray icon shows and what its menu offers, from the same status the
//! window reads.
//!
//! Pure: no platform calls, so every state can be tested here. The platform
//! backends draw [`TrayView`] and send back the [`Action`] that was picked.

use chrono::{DateTime, Utc};

use crate::capture::Status;
use crate::failure::FailureKind;
use crate::schedule::{Mode, ago};

/// The icon's state, which the person reads at a glance.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Glyph {
    UpToDate,
    Syncing,
    /// Signed out, offline, stopped or failing: something needs a look.
    Attention,
    Paused,
}

/// What a menu entry does when picked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    SyncNow,
    TogglePause,
    OpenWebApp,
    ShowWindow,
    OpenSettings,
    Quit,
}

impl Action {
    const ALL: [Self; 6] = [
        Self::SyncNow,
        Self::TogglePause,
        Self::OpenWebApp,
        Self::ShowWindow,
        Self::OpenSettings,
        Self::Quit,
    ];

    /// A number for native menus, which identify items by integer. Never 0,
    /// which Win32 menus return for "nothing picked".
    #[must_use]
    pub fn id(self) -> u32 {
        match self {
            Self::SyncNow => 1,
            Self::TogglePause => 2,
            Self::OpenWebApp => 3,
            Self::ShowWindow => 4,
            Self::Quit => 6,
            Self::OpenSettings => 7,
        }
    }

    #[must_use]
    pub fn from_id(id: u32) -> Option<Self> {
        Self::ALL.into_iter().find(|action| action.id() == id)
    }
}

/// One line of the menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    /// A line that informs and cannot be picked.
    Info(String),
    Separator,
    Item {
        label: String,
        action: Action,
        enabled: bool,
    },
    Check {
        label: String,
        action: Action,
        checked: bool,
        enabled: bool,
    },
}

/// Everything a backend draws.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayView {
    pub glyph: Glyph,
    pub tooltip: String,
    pub entries: Vec<Entry>,
}

/// What the tray is drawn from.
#[derive(Debug, Clone)]
pub struct Snapshot {
    /// `None` while the first read of this machine's configuration runs.
    pub status: Option<Status>,
    pub mode: Mode,
    pub can_capture: bool,
    pub has_web_app: bool,
    pub now: DateTime<Utc>,
    /// A chat import or sign-in problem overrides an otherwise idle status.
    pub chat_status: Option<(Glyph, &'static str)>,
}

fn waiting(status: &Status) -> u64 {
    status.queued.unwrap_or(0) + status.retrying.unwrap_or(0)
}

fn files(count: u64) -> String {
    if count == 1 {
        "1 file".to_owned()
    } else {
        format!("{count} files")
    }
}

fn synced(status: &Status, now: DateTime<Utc>) -> Option<String> {
    status
        .last_sync_at
        .as_deref()
        .map(|at| format!("synced {}", ago(at, now)))
}

fn with_synced(head: &str, status: &Status, now: DateTime<Utc>) -> String {
    synced(status, now).map_or_else(|| head.to_owned(), |when| format!("{head} · {when}"))
}

/// The icon and the status line.
#[must_use]
pub fn headline(snapshot: &Snapshot) -> (Glyph, String) {
    let Some(status) = &snapshot.status else {
        return (Glyph::Syncing, "Starting".to_owned());
    };
    let now = snapshot.now;
    let left = waiting(status);
    match snapshot.mode {
        Mode::SignedOut => return (Glyph::Attention, "Signed out".to_owned()),
        Mode::Stopped => {
            return (
                Glyph::Attention,
                "Syncing stopped, sign in again".to_owned(),
            );
        }
        Mode::Busy if left > 0 => return (Glyph::Syncing, format!("Syncing {}", files(left))),
        Mode::Busy => return (Glyph::Syncing, "Syncing".to_owned()),
        Mode::Paused if status.external_sync => {
            return (Glyph::Paused, "App paused · CLI syncing".to_owned());
        }
        Mode::Paused => return (Glyph::Paused, with_synced("Paused", status, now)),
        Mode::Capturing => {}
    }
    if status.disk_low.is_some() {
        return (
            Glyph::Attention,
            "Disk nearly full, capture waits".to_owned(),
        );
    }
    match status.last_error.as_ref().map(|failure| failure.kind) {
        Some(FailureKind::Unreachable) => {
            return (Glyph::Attention, format!("Offline, {left} waiting"));
        }
        Some(FailureKind::Temporary) | None => {}
        Some(_) => return (Glyph::Attention, format!("Sync failed, {left} waiting")),
    }
    if left > 0 {
        (Glyph::Syncing, format!("{} waiting to upload", files(left)))
    } else {
        if let Some((glyph, text)) = snapshot.chat_status {
            return (glyph, text.to_owned());
        }
        let line = status.last_sync_at.as_deref().map_or_else(
            || "Up to date".to_owned(),
            |at| format!("Synced {}", ago(at, now)),
        );
        (Glyph::UpToDate, line)
    }
}

fn info(text: impl Into<String>) -> Entry {
    Entry::Info(text.into())
}

fn item(label: &str, action: Action, enabled: bool) -> Entry {
    Entry::Item {
        label: label.to_owned(),
        action,
        enabled,
    }
}

/// The whole tray: icon, tooltip and menu.
#[must_use]
pub fn view(snapshot: &Snapshot) -> TrayView {
    let (glyph, line) = headline(snapshot);
    let mut entries = vec![info(line.clone())];
    let signed_in = snapshot
        .status
        .as_ref()
        .is_some_and(|status| status.signed_in);
    let paused = snapshot.mode == Mode::Paused;
    let can_pause = matches!(snapshot.mode, Mode::Capturing | Mode::Busy | Mode::Paused);
    entries.extend([
        Entry::Separator,
        item("Open Memoar", Action::ShowWindow, true),
        item(
            "Open archive in browser",
            Action::OpenWebApp,
            snapshot.has_web_app,
        ),
        Entry::Separator,
        item("Sync now", Action::SyncNow, snapshot.can_capture),
        item(
            if paused {
                "Resume syncing"
            } else {
                "Pause syncing"
            },
            Action::TogglePause,
            can_pause,
        ),
        Entry::Separator,
        item("Settings…", Action::OpenSettings, signed_in),
        Entry::Separator,
        item("Quit Memoar", Action::Quit, true),
    ]);
    TrayView {
        glyph,
        tooltip: format!("memoar: {line}"),
        entries,
    }
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
