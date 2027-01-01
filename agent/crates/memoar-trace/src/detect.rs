//! Which commits a session produced.
//!
//! Two kinds of evidence count. A commit the session created itself, because
//! one of its shell commands printed it, is linked whatever it contains. A
//! commit made later by someone else is linked only when every file it
//! changed was edited by the session, the session edited them before the
//! commit, and the commit came no later than `COMMIT_GRACE_HOURS` after the
//! session's last edit.
//!
//! Line ranges are the commit's own added lines, from the hunk headers of its
//! first-parent diff, for the files the session edited. That is what the
//! Agent Trace specification asks for: positions at the recorded revision.
//! When the diff cannot be read, the ranges the tool results gave are used.

use crate::emit::trace_for;
use crate::git::{CommitInfo, Repo};
use crate::link::{CommitLink, LinkOrigin, LinkedFile, LinkedRange, normalize_remote};
use crate::paths::relative_to_repo;
use crate::trail::{EventKind, LineRange, SessionTrail};
use chrono::{DateTime, Duration, Utc};
use std::collections::{BTreeMap, HashSet};

/// How long after a session's last edit a commit of only its files still counts.
pub const COMMIT_GRACE_HOURS: i64 = 2;

struct Edit {
    at: DateTime<Utc>,
    path: String,
    ranges: Vec<LineRange>,
}

/// The commits `trail` produced in `repo`, each with its Agent Trace record.
#[must_use]
pub fn detect(trail: &SessionTrail, repo: &Repo) -> Vec<CommitLink> {
    if trail.native_session_id.is_empty() {
        return Vec::new();
    }
    let edits = edits_in_repo(trail, repo);
    let context = Context {
        trail,
        repo,
        repository: repo.origin_url().as_deref().and_then(normalize_remote),
        reviews: reviews(trail),
    };
    let mut claimed: HashSet<String> = HashSet::new();
    let mut links = Vec::new();
    let mut previous: Option<DateTime<Utc>> = None;
    for event in &trail.events {
        let EventKind::Commit { sha } = &event.kind else {
            continue;
        };
        let Some(full) = repo.resolve_commit(sha) else {
            continue;
        };
        if claimed.contains(&full) {
            continue;
        }
        let Ok(info) = repo.commit(&full) else {
            continue;
        };
        let window: Vec<&Edit> = edits
            .iter()
            .filter(|e| e.at <= event.at && previous.is_none_or(|p| e.at > p))
            .filter(|e| info.files.contains(&e.path))
            .collect();
        claimed.insert(full);
        links.push(context.link(&info, &window, event.at));
        previous = Some(event.at);
    }
    let inferred = inferred(&context, &edits, &mut claimed, &links);
    links.extend(inferred);
    links
}

/// Commits of only the session's files, oldest first. An edit belongs to
/// the first linked commit after it, so a later commit does not claim turns
/// an earlier one already covered.
fn inferred(
    context: &Context,
    edits: &[Edit],
    claimed: &mut HashSet<String>,
    explicit: &[CommitLink],
) -> Vec<CommitLink> {
    let (Some(first), Some(last)) = (
        edits.iter().map(|e| e.at).min(),
        edits.iter().map(|e| e.at).max(),
    ) else {
        return Vec::new();
    };
    let edited: HashSet<&str> = edits.iter().map(|e| e.path.as_str()).collect();
    let until = last + Duration::hours(COMMIT_GRACE_HOURS);
    let Ok(mut candidates) = context.repo.commits_between(first, until) else {
        return Vec::new();
    };
    candidates.reverse();
    let mut linked_at: Vec<DateTime<Utc>> = explicit.iter().map(|l| l.committed_at).collect();
    let mut links = Vec::new();
    for sha in candidates {
        if claimed.contains(&sha) {
            continue;
        }
        let Ok(info) = context.repo.commit(&sha) else {
            continue;
        };
        if info.files.is_empty() || !info.files.iter().all(|f| edited.contains(f.as_str())) {
            continue;
        }
        let after = linked_at
            .iter()
            .copied()
            .filter(|t| *t < info.committed_at)
            .max();
        let window: Vec<&Edit> = edits
            .iter()
            .filter(|e| e.at <= info.committed_at && after.is_none_or(|t| e.at > t))
            .filter(|e| info.files.contains(&e.path))
            .collect();
        let Some(turns_to) = window.iter().map(|e| e.at).max() else {
            continue;
        };
        claimed.insert(sha);
        linked_at.push(info.committed_at);
        links.push(context.link(&info, &window, turns_to));
    }
    links
}

struct Context<'a> {
    trail: &'a SessionTrail,
    repo: &'a Repo,
    repository: Option<String>,
    reviews: Vec<String>,
}

impl Context<'_> {
    fn link(&self, info: &CommitInfo, window: &[&Edit], turns_to: DateTime<Utc>) -> CommitLink {
        let added = self.repo.added_lines(&info.sha).unwrap_or_default();
        let files = info
            .files
            .iter()
            .map(|path| LinkedFile {
                path: path.clone(),
                ranges: ranges_for(path, window, &added),
            })
            .collect();
        let turns_from = window.iter().map(|e| e.at).min().unwrap_or(turns_to);
        let mut link = CommitLink {
            tool: self.trail.tool.clone(),
            native_session_id: self.trail.native_session_id.clone(),
            commit_sha: info.sha.clone(),
            repository: self.repository.clone(),
            committed_at: info.committed_at,
            turns_from: Some(turns_from),
            turns_to: Some(turns_to),
            files,
            pull_requests: self.reviews.clone(),
            origin: LinkOrigin::Detected,
            trace: None,
        };
        link.trace = trace_for(&link, self.trail.model.as_deref());
        link
    }
}

/// The commit's added lines in a file the session edited, or the ranges the
/// tool results gave when the diff has none. Files the session did not edit
/// get no ranges: the session committed them, it did not write them.
fn ranges_for(
    path: &str,
    window: &[&Edit],
    added: &BTreeMap<String, Vec<LineRange>>,
) -> Vec<LinkedRange> {
    let own: Vec<LineRange> = window
        .iter()
        .filter(|e| e.path == path)
        .flat_map(|e| e.ranges.iter().copied())
        .collect();
    if !window.iter().any(|e| e.path == path) {
        return Vec::new();
    }
    let chosen = match added.get(path) {
        Some(lines) if !lines.is_empty() => lines.clone(),
        _ => own,
    };
    merge(chosen)
}

/// Sorted, with overlapping and adjacent ranges joined.
pub(crate) fn merge(mut ranges: Vec<LineRange>) -> Vec<LinkedRange> {
    ranges.sort();
    let mut merged: Vec<LinkedRange> = Vec::new();
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range.start <= last.end_line.saturating_add(1) => {
                last.end_line = last.end_line.max(range.end);
            }
            _ => merged.push(LinkedRange {
                start_line: range.start,
                end_line: range.end,
            }),
        }
    }
    merged
}

fn edits_in_repo(trail: &SessionTrail, repo: &Repo) -> Vec<Edit> {
    let cwd = trail.cwd.as_deref();
    trail
        .events
        .iter()
        .filter_map(|event| {
            let EventKind::Edit { path, ranges } = &event.kind else {
                return None;
            };
            Some(Edit {
                at: event.at,
                path: relative_to_repo(path, cwd, repo.root())?,
                ranges: ranges.clone(),
            })
        })
        .collect()
}

fn reviews(trail: &SessionTrail) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for event in &trail.events {
        if let EventKind::PullRequest { url } = &event.kind
            && !urls.contains(url)
        {
            urls.push(url.clone());
        }
    }
    urls
}
