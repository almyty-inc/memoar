//! Connecting agents to the archive, as `memoar integrate` does.
//!
//! Connecting an agent gives it memoar's MCP server in its own config file and
//! the memoar skill where it loads skills from. The CLI does the work, merging
//! into each file and backing it up first. A change is planned with
//! `--dry-run` and shown before it is applied.

use std::ffi::OsString;
use std::path::Path;

use memoar_cli::{AppError, Cli, Command, IntegrateArgs};
use serde_json::Value;

use super::said;
use crate::fields::text;
use crate::paths::{CONFIG_DIR_VAR, DATA_DIR_VAR, Paths};

/// Whether an agent has memoar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link {
    Connected,
    /// Set up, but by another copy of memoar or only in part.
    Outdated,
    NotConnected,
}

/// One agent `memoar integrate` supports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentRow {
    pub id: String,
    pub name: String,
    /// Found on this computer.
    pub found: bool,
    pub link: Link,
    /// The config file the MCP server goes into.
    pub config: String,
}

impl AgentRow {
    /// What the row says under the agent's name.
    #[must_use]
    pub fn words(&self) -> &'static str {
        match (self.link, self.found) {
            (Link::Connected, _) => "Connected",
            (Link::Outdated, _) => "Update available",
            (Link::NotConnected, true) => "Not connected",
            (Link::NotConnected, false) => "Not found on this computer",
        }
    }
}

/// One file a change writes, and what happens to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChange {
    pub path: String,
    pub action: String,
}

/// What connecting or disconnecting some agents changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub connect: bool,
    pub updating: bool,
    pub ids: Vec<String>,
    pub names: Vec<String>,
    pub files: Vec<FileChange>,
    /// What the agents ask of the person afterwards, such as a restart.
    pub notes: Vec<String>,
}

impl Plan {
    /// The heading over the list of files.
    #[must_use]
    pub fn heading(&self) -> String {
        let verb = if self.updating {
            "Update"
        } else if self.connect {
            "Connect"
        } else {
            "Disconnect"
        };
        format!("{verb} {}", self.names.join(", "))
    }

    /// The sentence after it was applied.
    #[must_use]
    pub fn outcome(&self) -> String {
        let verb = if self.updating {
            "Updated"
        } else if self.connect {
            "Connected"
        } else {
            "Disconnected"
        };
        let mut said = format!("{verb} {}.", self.names.join(", "));
        if self.connect {
            said.push_str(" Restart an agent that is open to load memoar.");
        }
        said
    }

    /// Whether applying it writes anything at all.
    #[must_use]
    pub fn changes_anything(&self) -> bool {
        self.files
            .iter()
            .any(|file| file.action != words_of("unchanged") && file.action != words_of("absent"))
    }
}

/// The CLI's word for a file's fate, in the window's.
fn words_of(action: &str) -> String {
    match action {
        "created" => "Created",
        "updated" => "Changed, the old file is kept as a backup",
        "unchanged" => "Already up to date",
        "removed" => "memoar's part removed",
        "absent" => "Nothing of memoar's in it",
        other => other,
    }
    .to_owned()
}

fn link_of(item: &Value) -> Link {
    let mcp = text(item, &["mcp", "status"]).unwrap_or_default();
    let skill = text(item, &["skill", "status"]);
    match (mcp.as_str(), skill.as_deref()) {
        ("current", None | Some("current")) => Link::Connected,
        // A shared skill can be installed by a different agent. Only the
        // per-agent MCP entry grants archive access.
        ("missing", _) => Link::NotConnected,
        _ => Link::Outdated,
    }
}

/// The agents in `memoar integrate`'s list, found ones first.
#[must_use]
pub fn rows(value: &Value) -> Vec<AgentRow> {
    let mut rows: Vec<AgentRow> = value
        .get("agents")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|item| AgentRow {
            id: text(item, &["agent"]).unwrap_or_default(),
            name: text(item, &["name"]).unwrap_or_default(),
            found: item.get("detected").and_then(Value::as_bool) == Some(true),
            link: link_of(item),
            config: text(item, &["mcp", "path"]).unwrap_or_default(),
        })
        .collect();
    rows.sort_by_key(|row| !(row.found || row.link != Link::NotConnected));
    rows
}

/// The files a run of `memoar integrate` changed, or with `--dry-run` would.
#[must_use]
pub fn plan_of(value: &Value, connect: bool) -> Plan {
    let agents = value.get("agents").and_then(Value::as_array);
    let mut plan = Plan {
        connect,
        updating: false,
        ids: Vec::new(),
        names: Vec::new(),
        files: Vec::new(),
        notes: Vec::new(),
    };
    for agent in agents.into_iter().flatten() {
        plan.ids.push(text(agent, &["agent"]).unwrap_or_default());
        plan.names.push(text(agent, &["name"]).unwrap_or_default());
        let mcp = agent.pointer("/mcp/change").into_iter();
        let skill = agent
            .pointer("/skill/files")
            .and_then(Value::as_array)
            .into_iter()
            .flatten();
        for change in mcp.chain(skill) {
            let path = text(change, &["path"]).unwrap_or_default();
            // Agents that share a skills folder list its files once.
            if plan.files.iter().any(|file| file.path == path) {
                continue;
            }
            plan.files.push(FileChange {
                path,
                action: words_of(&text(change, &["action"]).unwrap_or_default()),
            });
        }
        if let Some(note) = text(agent, &["note"]) {
            plan.notes.push(note);
        }
    }
    plan
}

/// `memoar integrate` as the CLI runs it here: with the directories this app
/// was pointed at, so the server an agent starts reads the same credential.
fn cli(args: IntegrateArgs, lookup: &dyn Fn(&str) -> Option<OsString>) -> Cli {
    let set = |name: &str| {
        lookup(name)
            .filter(|value| !value.is_empty())
            .map(Into::into)
    };
    Cli {
        json: true,
        config_dir: set(CONFIG_DIR_VAR),
        data_dir: set(DATA_DIR_VAR),
        capture_home: None,
        command: Command::Integrate(args),
    }
}

fn integrate(
    paths: &Paths,
    program: &Path,
    agents: Vec<String>,
    dry_run: bool,
    uninstall: bool,
) -> Result<Value, AppError> {
    let args = IntegrateArgs {
        agents,
        dry_run,
        uninstall,
        mcp_only: false,
        skill_only: false,
        command: Some(program.display().to_string()),
    };
    let cli = cli(args, &|name| std::env::var_os(name));
    memoar_cli::execute(&cli, &paths.runtime()).map(|output| output.data)
}

/// Every supported agent and whether it is connected. Writes nothing.
///
/// # Errors
/// When an agent's config file cannot be read.
pub fn list(paths: &Paths, program: &Path) -> Result<Vec<AgentRow>, String> {
    integrate(paths, program, Vec::new(), false, false)
        .map(|value| rows(&value))
        .map_err(|error| said(&error))
}

/// What connecting (or disconnecting) `ids` would change. Writes nothing.
///
/// # Errors
/// When a config file cannot be read or parsed: then nothing is changed.
pub fn plan(paths: &Paths, program: &Path, ids: &[String], connect: bool) -> Result<Plan, String> {
    integrate(paths, program, ids.to_vec(), true, !connect)
        .map(|value| plan_of(&value, connect))
        .map_err(|error| said(&error))
}

/// Applies `plan`.
///
/// # Errors
/// When a file cannot be written. Files are all planned before the first is
/// written, so a file that cannot be parsed leaves every file as it was.
pub fn apply(paths: &Paths, program: &Path, plan: &Plan) -> Result<Plan, String> {
    integrate(paths, program, plan.ids.clone(), false, !plan.connect)
        .map(|value| Plan {
            updating: plan.updating,
            ..plan_of(&value, plan.connect)
        })
        .map_err(|error| said(&error))
}

#[cfg(test)]
#[path = "agents_tests.rs"]
mod tests;
