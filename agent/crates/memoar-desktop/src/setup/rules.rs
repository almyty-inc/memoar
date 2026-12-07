//! What capture takes, as `memoar policy` shows and changes it: how far back
//! it reaches, which projects it leaves out, and the free space it keeps.

use memoar_cli::{Command, PolicyArgs};
use serde_json::Value;

use super::{run, said};
use crate::fields::{number, text};
use crate::paths::Paths;

/// The choices for how far back capture reaches: what the window says, and
/// what `memoar policy --since` is given.
pub const REACH: [(&str, &str); 4] = [
    ("30 days", "default"),
    ("90 days", "90d"),
    ("1 year", "365d"),
    ("Everything", "all"),
];

/// The rules in force.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Rules {
    /// The `since` setting as written, `None` for the default window.
    pub since: Option<String>,
    /// Workspaces left out, as globs.
    pub exclude: Vec<String>,
    /// Set only when someone chose a reserve. `None` is the default rule.
    pub min_free: Option<u64>,
    /// The CLI's sentence about the disk: what is free and what is kept.
    pub disk: String,
}

impl Rules {
    /// The index in [`REACH`] of the setting in force, `None` for a setting
    /// made some other way, such as a date.
    #[must_use]
    pub fn reach(&self) -> Option<usize> {
        let setting = self.since.as_deref().unwrap_or("default");
        REACH.iter().position(|(_, value)| *value == setting)
    }

    /// How far back capture reaches, in words.
    #[must_use]
    pub fn reach_words(&self) -> String {
        match (self.reach(), self.since.as_deref()) {
            (Some(0), _) => {
                "Sessions from the 30 days before the first capture, and everything after."
                    .to_owned()
            }
            (Some(3), _) => "Every session, however old.".to_owned(),
            (Some(index), _) => format!("Sessions from the last {}.", REACH[index].0),
            (None, Some(other)) => format!("Sessions since {other}, set from the command line."),
            (None, None) => String::new(),
        }
    }

    /// The disk reserve, in words.
    #[must_use]
    pub fn reserve_words(&self) -> String {
        let rule = if self.min_free.is_some() {
            "Your setting"
        } else {
            "The default: 5% of the disk, between 2 GiB and 10 GiB"
        };
        if self.disk.is_empty() {
            rule.to_owned()
        } else {
            format!("{rule}. Now {}.", self.disk)
        }
    }
}

/// One change to the rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    Reach(String),
    Exclude(String),
    /// Takes a glob off the list.
    Keep(String),
    /// A size such as `5GB`, or `default`.
    Reserve(String),
}

#[must_use]
pub fn rules_of(value: &Value) -> Rules {
    Rules {
        since: text(value, &["sinceSetting"]),
        exclude: value
            .pointer("/policy/exclude")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        min_free: number(value, &["minFreeBytes"]),
        disk: text(value, &["disk", "detail"]).unwrap_or_default(),
    }
}

/// The CLI arguments for `change`. An empty glob or size is refused here,
/// before the CLI sees it.
///
/// # Errors
/// When the input is empty.
pub fn args_of(change: &Change) -> Result<PolicyArgs, String> {
    let mut args = PolicyArgs::default();
    let given = |value: &str, missing: &str| {
        let value = value.trim();
        if value.is_empty() {
            Err(missing.to_owned())
        } else {
            Ok(value.to_owned())
        }
    };
    match change {
        Change::Reach(since) => args.since = Some(since.clone()),
        Change::Exclude(glob) => {
            args.exclude = vec![given(
                glob,
                "Enter a folder or a pattern such as **/scratch/**.",
            )?];
        }
        Change::Keep(glob) => args.remove = vec![glob.clone()],
        Change::Reserve(size) => {
            args.min_free =
                Some(given(size, "Enter a size such as 5 GB, or default.")?.replace(' ', ""));
        }
    }
    Ok(args)
}

/// # Errors
/// When this computer is not signed in.
pub fn read(paths: &Paths) -> Result<Rules, String> {
    run(paths, Command::Policy(PolicyArgs::default()))
        .map(|value| rules_of(&value))
        .map_err(|error| said(&error))
}

/// Makes `change` and returns the rules in force after it.
///
/// # Errors
/// When the input is not one the CLI accepts, or the configuration cannot be
/// written.
pub fn change(paths: &Paths, change: &Change) -> Result<Rules, String> {
    run(paths, Command::Policy(args_of(change)?))
        .map(|value| rules_of(&value))
        .map_err(|error| said(&error))
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
