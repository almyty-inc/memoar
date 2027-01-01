//! Agent Trace records kept as git notes under `refs/notes/agent-trace`.
//!
//! Reading them is always on: they are in the repository already, and a note
//! pushed from another machine is how a link travels. Writing them is off
//! unless the repository itself opts in with `git config memoar.traceNotes
//! true`. A note holds one record, or several as JSON lines. Records other
//! tools wrote are kept as they are when Memoar adds its own.

use crate::emit::{is_ours, our_metadata, session_of_uri};
use crate::error::TraceError;
use crate::git::Repo;
use crate::link::{CommitLink, LinkOrigin, LinkedFile, LinkedRange};
use crate::record::{Conversation, TraceRecord, parse_records};
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::BTreeMap;

/// The notes ref, as `git notes --ref` takes it.
pub const NOTES_REF: &str = "agent-trace";

/// The repository setting that allows Memoar to write notes.
pub const OPT_IN_KEY: &str = "memoar.traceNotes";

/// Whether the repository opted in to notes written by Memoar.
#[must_use]
pub fn notes_enabled(repo: &Repo) -> bool {
    repo.config_flag(OPT_IN_KEY)
}

/// Write the records of `links` as notes, if the repository opted in.
/// Returns how many commits got a new or changed note.
pub fn write_notes(repo: &Repo, links: &[CommitLink]) -> Result<usize, TraceError> {
    if !notes_enabled(repo) {
        return Ok(0);
    }
    let mut by_commit: BTreeMap<&str, Vec<&TraceRecord>> = BTreeMap::new();
    for link in links {
        if let Some(trace) = &link.trace {
            by_commit.entry(&link.commit_sha).or_default().push(trace);
        }
    }
    let mut written = 0;
    for (sha, fresh) in by_commit {
        let existing = match repo.note(NOTES_REF, sha) {
            Some(text) => match parse_records(&text) {
                Ok(records) => records,
                // Not Agent Trace: leave a note we do not understand alone.
                Err(_) => continue,
            },
            None => Vec::new(),
        };
        let mut merged: Vec<TraceRecord> = existing
            .iter()
            .filter(|r| !is_ours(r) || fresh.iter().all(|f| f.id != r.id))
            .cloned()
            .collect();
        merged.extend(fresh.into_iter().cloned());
        if merged == existing {
            continue;
        }
        let body = merged
            .iter()
            .map(TraceRecord::to_json)
            .collect::<Result<Vec<_>, _>>()?
            .join("\n");
        repo.add_note(NOTES_REF, sha, &format!("{body}\n"))?;
        written += 1;
    }
    Ok(written)
}

/// Links from every Agent Trace note in the repository. Notes that are not
/// valid records, and conversations that name no session, are skipped.
#[must_use]
pub fn import_notes(repo: &Repo, repository: Option<&str>) -> Vec<CommitLink> {
    let mut links = Vec::new();
    for sha in repo.noted_commits(NOTES_REF) {
        let Some(Ok(records)) = repo.note(NOTES_REF, &sha).map(|t| parse_records(&t)) else {
            continue;
        };
        for record in &records {
            links.extend(links_from_record(record, &sha, repository));
        }
    }
    links
}

/// One link per session a record names. `commit` is the commit the record is
/// attached to, which wins over the record's own `vcs.revision`.
#[must_use]
pub fn links_from_record(
    record: &TraceRecord,
    commit: &str,
    repository: Option<&str>,
) -> Vec<CommitLink> {
    let Ok(committed_at) = DateTime::parse_from_rfc3339(&record.timestamp) else {
        return Vec::new();
    };
    let committed_at = committed_at.with_timezone(&Utc);
    let tool_name = record.tool.as_ref().and_then(|t| t.name.as_deref());
    let mut sessions: BTreeMap<(String, String), Vec<LinkedFile>> = BTreeMap::new();
    for file in &record.files {
        for conversation in &file.conversations {
            let Some(session) = session_of(conversation, tool_name) else {
                continue;
            };
            let ranges = conversation
                .ranges
                .iter()
                .map(|r| LinkedRange {
                    start_line: r.start_line,
                    end_line: r.end_line,
                })
                .collect();
            sessions.entry(session).or_default().push(LinkedFile {
                path: file.path.clone(),
                ranges,
            });
        }
    }
    let ours = our_metadata(record);
    sessions
        .into_iter()
        .map(|((tool, native_session_id), files)| CommitLink {
            tool,
            native_session_id,
            commit_sha: commit.to_ascii_lowercase(),
            repository: repository.map(str::to_string),
            committed_at,
            turns_from: moment(ours, "turnsFrom"),
            turns_to: moment(ours, "turnsTo"),
            files,
            pull_requests: Vec::new(),
            origin: LinkOrigin::TraceRecord,
            trace: Some(record.clone()),
        })
        .collect()
}

/// The session a conversation came from. Memoar's own URL names it exactly.
/// Another tool's conversation or session URL is read as ending in the
/// agent's session id, the way agents name their transcript files.
fn session_of(conversation: &Conversation, tool_name: Option<&str>) -> Option<(String, String)> {
    let related = conversation.related.iter().flatten();
    let urls = conversation
        .url
        .iter()
        .chain(related.clone().map(|r| &r.url));
    if let Some(found) = urls.clone().find_map(|u| session_of_uri(u)) {
        return Some(found);
    }
    let tool = source_for(tool_name?)?;
    let url = related
        .filter(|r| r.kind == "session")
        .map(|r| &r.url)
        .chain(conversation.url.iter())
        .next()?;
    let last = url.trim_end_matches('/').rsplit('/').next()?;
    let id = last.strip_suffix(".jsonl").unwrap_or(last);
    (!id.is_empty()).then(|| (tool, id.to_string()))
}

/// The capture source a foreign tool name stands for, when it is one Memoar
/// captures.
pub(crate) fn source_for(tool_name: &str) -> Option<String> {
    let name = tool_name.to_ascii_lowercase();
    if name.contains("claude") {
        Some(crate::claude::TOOL.to_string())
    } else if name.contains("codex") {
        Some(crate::codex::TOOL.to_string())
    } else {
        None
    }
}

fn moment(ours: Option<&Value>, key: &str) -> Option<DateTime<Utc>> {
    let text = ours?.get(key)?.as_str()?;
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.with_timezone(&Utc))
}
