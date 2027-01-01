//! `memoar commits`: which git commits the captured sessions on this computer
//! produced, as Agent Trace records.
//!
//! It reads transcripts and repositories and prints what it found. A
//! repository that set `git config memoar.traceNotes true` also gets the
//! records as notes under `refs/notes/agent-trace`. Nothing is sent anywhere
//! unless `--upload` asks for it.

mod scan;
pub(crate) mod upload;

use clap::Args;
use memoar_trace::{CommitLink, LinkOrigin, SOURCES, notes_enabled, write_notes};
use serde_json::{Value, json};
use std::collections::BTreeSet;

use crate::CommandOutput;
use crate::capture_policy::effective_policy;
use crate::config::{RuntimePaths, load_config};
use crate::error::AppError;

#[derive(Debug, Args)]
pub struct CommitsArgs {
    /// How far back to read transcripts: `all`, a date, or a duration such as
    /// `30d`. Defaults to the capture policy's window.
    #[arg(long)]
    pub since: Option<String>,
    /// Read only this source (`claude-code`, `codex`). Repeatable.
    #[arg(long = "source")]
    pub sources: Vec<String>,
    /// List every link: commit, session, files and line ranges.
    #[arg(long)]
    pub list: bool,
    /// Do not write notes, even to repositories that opted in.
    #[arg(long)]
    pub no_notes: bool,
    /// Send the links to the archive, when it takes them. Without this flag
    /// nothing leaves the computer.
    #[arg(long)]
    pub upload: bool,
}

pub(crate) fn commits(args: &CommitsArgs, paths: &RuntimePaths) -> Result<CommandOutput, AppError> {
    let config = load_config(paths)?;
    let (policy, _) = effective_policy(&config, None, args.since.as_deref())?;
    let sources: Vec<&str> = SOURCES
        .iter()
        .copied()
        .filter(|id| args.sources.is_empty() || args.sources.iter().any(|s| s == id))
        .filter(|id| config.enabled(id))
        .collect();
    if let Some(unknown) = args.sources.iter().find(|s| !SOURCES.contains(&s.as_str())) {
        return Err(AppError::usage(format!(
            "memoar commits reads {}, not {unknown}",
            SOURCES.join(" and ")
        )));
    }
    let found = scan::scan(&paths.home, &sources, &policy, policy.since);
    let mut repositories = Vec::new();
    let mut all_links: Vec<&CommitLink> = Vec::new();
    for (root, entry) in &found.repos {
        let enabled = notes_enabled(&entry.repo);
        let written = if enabled && !args.no_notes {
            write_notes(&entry.repo, &entry.links).unwrap_or(0)
        } else {
            0
        };
        let sessions: BTreeSet<(&str, &str)> = entry
            .links
            .iter()
            .map(|l| (l.tool.as_str(), l.native_session_id.as_str()))
            .collect();
        let commits: BTreeSet<&str> = entry.links.iter().map(|l| l.commit_sha.as_str()).collect();
        repositories.push(json!({
            "root": root,
            "repository": entry.links.iter().find_map(|l| l.repository.clone()),
            "sessions": sessions.len(),
            "commits": commits.len(),
            "links": entry.links.len(),
            "notesEnabled": enabled,
            "notesWritten": written,
        }));
        all_links.extend(entry.links.iter());
    }
    let mut data = json!({
        "sources": sources,
        "since": policy.since.map(|t| t.to_rfc3339()),
        "transcriptsRead": found.transcripts,
        "excludedByPolicy": found.excluded,
        "outsideGit": found.outside_git,
        "links": all_links.len(),
        "byOrigin": by_origin(&all_links),
        "repositories": repositories,
    });
    if args.list {
        data["linkList"] = Value::Array(all_links.iter().map(|l| link_value(l)).collect());
    }
    if args.upload {
        data["upload"] = upload::upload(paths, &all_links)?;
    }
    Ok(CommandOutput {
        command: "commits".to_owned(),
        data,
    })
}

fn by_origin(links: &[&CommitLink]) -> Value {
    let count = |origin: LinkOrigin| links.iter().filter(|l| l.origin == origin).count();
    json!({
        "detected": count(LinkOrigin::Detected),
        "traceRecord": count(LinkOrigin::TraceRecord),
        "checkpoint": count(LinkOrigin::Checkpoint),
    })
}

/// A link without its trace record, which repeats the same facts at length.
fn link_value(link: &CommitLink) -> Value {
    let mut value = serde_json::to_value(link).unwrap_or(Value::Null);
    if let Some(map) = value.as_object_mut() {
        map.remove("trace");
    }
    value
}
