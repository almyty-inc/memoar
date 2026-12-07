//! "Check setup": `memoar doctor`'s checks in plain words, each with what to
//! do when it did not pass.

use memoar_cli::Command;
use serde_json::Value;

use super::{run, said};
use crate::fields::text;
use crate::paths::Paths;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Passed,
    Failed,
    /// Could not be measured, which is not a pass.
    NotChecked,
}

impl Outcome {
    #[must_use]
    pub fn words(self) -> &'static str {
        match self {
            Self::Passed => "Passed",
            Self::Failed => "Needs attention",
            Self::NotChecked => "Not checked",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    /// The CLI's name for it, which the tests find it by.
    pub name: String,
    pub title: String,
    pub outcome: Outcome,
    /// What the CLI measured.
    pub detail: String,
    /// What to do, when it did not pass.
    pub fix: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checkup {
    pub checks: Vec<Check>,
}

impl Checkup {
    /// The line over the list.
    #[must_use]
    pub fn summary(&self) -> String {
        let failed = self
            .checks
            .iter()
            .filter(|check| check.outcome == Outcome::Failed)
            .count();
        let unchecked = self
            .checks
            .iter()
            .filter(|check| check.outcome == Outcome::NotChecked)
            .count();
        match (failed, unchecked) {
            (0, 0) => "Everything works.".to_owned(),
            (0, n) => format!("Nothing failed, but {n} could not be checked."),
            (1, _) => "1 thing needs attention.".to_owned(),
            (n, _) => format!("{n} things need attention."),
        }
    }
}

const SIGN_IN_AGAIN: &str = "Sign out, then sign in again.";

/// The check's title, and what to do when it fails.
fn words(name: &str) -> (&'static str, &'static str) {
    match name {
        "contract_version" => (
            "This app and the archive speak the same version",
            "Update memoar to the version the archive runs.",
        ),
        "queue_integrity" => (
            "The upload queue on this computer is readable",
            "Quit memoar and move the queue file named here aside. The next capture starts a new one.",
        ),
        "disk_space" => (
            "There is room on the disk",
            "Free some space, or lower the disk reserve in Capture rules.",
        ),
        "credentials" => ("This computer has a key for the archive", SIGN_IN_AGAIN),
        "source_table" => (
            "memoar knows the agents it captures from",
            "Install memoar again.",
        ),
        "source_symlinks" => (
            "No agent keeps its sessions behind a link",
            "memoar skips folders that are links. Move the folder back in place of the link.",
        ),
        "background_capture" => (
            "Capture keeps running",
            "Keep this app open, and turn on Start at login in its menu.",
        ),
        "api_reachable" => (
            "The archive answers",
            "Check the internet connection and the server address in Settings.",
        ),
        "credentials_accepted" => ("The archive accepts this computer's key", SIGN_IN_AGAIN),
        "machine_registered" => ("The archive knows this computer", SIGN_IN_AGAIN),
        "machine_token" => ("The archive lets this computer upload", SIGN_IN_AGAIN),
        "machine_state_published" => (
            "The archive has this computer's settings",
            "Capture now. It sends them again.",
        ),
        "artifacts_parsed" => (
            "Everything uploaded could be read",
            "Nothing is lost: the archive keeps these files, so a later version can read them.",
        ),
        _ => (
            "",
            "Run the check again. If it keeps failing, run memoar doctor in a terminal.",
        ),
    }
}

/// A name the app has no words for, readable anyway.
fn plain(name: &str) -> String {
    let spaced = name.replace('_', " ");
    let mut chars = spaced.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

#[must_use]
pub fn check_of(value: &Value) -> Check {
    let name = text(value, &["name"]).unwrap_or_default();
    let (title, fix) = words(&name);
    let outcome = match value.get("ok").and_then(Value::as_bool) {
        Some(true) => Outcome::Passed,
        Some(false) => Outcome::Failed,
        None => Outcome::NotChecked,
    };
    let fix = match outcome {
        Outcome::Passed => None,
        Outcome::Failed => Some(fix.to_owned()),
        Outcome::NotChecked => {
            Some("This could not be checked. Try again once the archive answers.".to_owned())
        }
    };
    Check {
        title: if title.is_empty() {
            plain(&name)
        } else {
            title.to_owned()
        },
        name,
        outcome,
        detail: text(value, &["detail"]).unwrap_or_default(),
        fix,
    }
}

/// The checks, the ones that need attention first.
#[must_use]
pub fn checkup_of(value: &Value) -> Checkup {
    let mut checks: Vec<Check> = value
        .get("checks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(check_of)
        .collect();
    checks.sort_by_key(|check| match check.outcome {
        Outcome::Failed => 0,
        Outcome::NotChecked => 1,
        Outcome::Passed => 2,
    });
    Checkup { checks }
}

/// Runs every check. Reaches the archive, so it can take a while.
///
/// # Errors
/// When this computer is not signed in.
pub fn run_checks(paths: &Paths) -> Result<Checkup, String> {
    run(paths, Command::Doctor)
        .map(|value| checkup_of(&value))
        .map_err(|error| said(&error))
}

#[cfg(test)]
#[path = "checkup_tests.rs"]
mod tests;
