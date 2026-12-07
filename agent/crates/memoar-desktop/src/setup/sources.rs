//! The session stores capture reads, as `memoar sources` lists and changes
//! them.

use memoar_cli::{Command, SourcesCommand};
use serde_json::Value;

use super::{run, said};
use crate::fields::{flag, text};
use crate::paths::Paths;

/// One store this agent knows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceRow {
    pub id: String,
    pub name: String,
    /// Its files are on this computer.
    pub found: bool,
    /// Capture reads it. On unless turned off.
    pub on: bool,
}

impl SourceRow {
    #[must_use]
    pub fn words(&self) -> &'static str {
        match (self.found, self.on) {
            (true, true) => "Found, captured",
            (true, false) => "Found, turned off",
            (false, true) => "Not found on this computer",
            (false, false) => "Not found, turned off",
        }
    }
}

/// The stores, found ones first and then by name.
#[must_use]
pub fn rows(value: &Value) -> Vec<SourceRow> {
    let mut rows: Vec<SourceRow> = value
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|item| {
            let id = text(item, &["id"]).unwrap_or_default();
            SourceRow {
                name: text(item, &["displayName"]).unwrap_or_else(|| id.clone()),
                id,
                found: flag(item, &["detected"]) == Some(true),
                on: flag(item, &["enabled"]) != Some(false),
            }
        })
        .collect();
    rows.sort_by(|a, b| b.found.cmp(&a.found).then_with(|| a.name.cmp(&b.name)));
    rows
}

/// What to say after a change: nothing when the archive has it too.
#[must_use]
pub fn changed_words(value: &Value) -> Option<String> {
    (flag(value, &["archive", "updated"]) == Some(false))
        .then(|| "Saved on this computer. The archive learns of it at the next capture.".to_owned())
}

/// # Errors
/// When the configuration cannot be read.
pub fn list(paths: &Paths) -> Result<Vec<SourceRow>, String> {
    run(
        paths,
        Command::Sources {
            command: SourcesCommand::List,
        },
    )
    .map(|value| rows(&value))
    .map_err(|error| said(&error))
}

/// Turns capture from `id` on or off, then lists the stores again.
///
/// # Errors
/// When this computer is not signed in, or the configuration cannot be
/// written.
pub fn set(paths: &Paths, id: &str, on: bool) -> Result<(Vec<SourceRow>, Option<String>), String> {
    let source = id.to_owned();
    let command = if on {
        SourcesCommand::Enable { source }
    } else {
        SourcesCommand::Disable { source }
    };
    let changed = run(paths, Command::Sources { command }).map_err(|error| said(&error))?;
    Ok((list(paths)?, changed_words(&changed)))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn found_stores_come_first_and_say_whether_they_are_captured() {
        let rows = rows(&json!({ "items": [
            { "id": "zed", "displayName": "Zed", "detected": false, "enabled": true },
            { "id": "codex", "displayName": "Codex CLI", "detected": true, "enabled": false },
            { "id": "claude-code", "displayName": "Claude Code", "detected": true, "enabled": true }
        ] }));

        let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
        assert_eq!(names, ["Claude Code", "Codex CLI", "Zed"]);
        assert_eq!(rows[0].words(), "Found, captured");
        assert_eq!(rows[1].words(), "Found, turned off");
        assert_eq!(rows[2].words(), "Not found on this computer");
    }

    #[test]
    fn a_store_without_a_setting_is_on() {
        let rows = rows(&json!({ "items": [ { "id": "x", "detected": true } ] }));
        assert!(rows[0].on);
        assert_eq!(rows[0].name, "x");
    }

    #[test]
    fn a_change_the_archive_missed_is_still_saved() {
        assert_eq!(
            changed_words(&json!({ "archive": { "updated": true } })),
            None
        );
        assert!(
            changed_words(&json!({ "archive": { "updated": false } }))
                .unwrap()
                .starts_with("Saved on this computer")
        );
    }
}
