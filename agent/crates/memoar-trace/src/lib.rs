//! Commit linkage: which git commits a captured session produced, recorded as
//! Agent Trace records (<https://agent-trace.dev>, version 0.1.0).
//!
//! The capture agent reads the transcripts it already has and the repository
//! the session ran in. Git is only read, except for the notes export that a
//! repository turns on for itself. What leaves the machine is commit ids,
//! repository-relative paths, line numbers, times and review URLs.

mod checkpoints;
mod claude;
mod codex;
mod detect;
mod emit;
mod error;
mod git;
mod hunks;
mod link;
mod notes;
mod paths;
mod record;
mod trail;

#[cfg(test)]
mod tests;

pub use crate::checkpoints::import_checkpoints;
pub use crate::detect::{COMMIT_GRACE_HOURS, detect};
pub use crate::emit::{TOOL_NAME, models_dev_id, session_of_uri, session_uri, trace_for};
pub use crate::error::TraceError;
pub use crate::git::{CommitInfo, Repo};
pub use crate::link::{CommitLink, LinkOrigin, LinkedFile, LinkedRange, normalize_remote};
pub use crate::notes::{NOTES_REF, OPT_IN_KEY, import_notes, notes_enabled, write_notes};
pub use crate::record::{
    Contributor, ContributorType, Conversation, MIME_TYPE, Range, Related, SPEC_VERSION, Tool,
    TraceFile, TraceRecord, Vcs, VcsType, parse_records,
};
pub use crate::trail::{EventKind, LineRange, SessionTrail, TrailEvent};

use std::path::Path;

/// The sources whose transcripts this crate reads.
pub const SOURCES: [&str; 2] = [claude::TOOL, codex::TOOL];

/// The trail of a transcript from `source`, or `None` for a source this crate
/// does not read.
#[must_use]
pub fn read_trail(source: &str, text: &str) -> Option<SessionTrail> {
    match source {
        claude::TOOL => Some(claude::read(text)),
        codex::TOOL => Some(codex::read(text)),
        _ => None,
    }
}

/// The links a transcript shows, when its session ran in a git repository.
/// `None` when the source is not read, the transcript touched no code, or its
/// working directory is not in a repository.
#[must_use]
pub fn link_transcript(source: &str, text: &str) -> Option<(Repo, Vec<CommitLink>)> {
    let trail = read_trail(source, text)?;
    if !trail.touches_code() {
        return None;
    }
    let repo = Repo::discover(Path::new(trail.cwd.as_deref()?))?;
    let links = detect(&trail, &repo);
    Some((repo, links))
}

/// The links a repository already records: Agent Trace notes, and checkpoint
/// metadata for commits since `since`.
#[must_use]
pub fn import_repository(
    repo: &Repo,
    since: Option<chrono::DateTime<chrono::Utc>>,
) -> Vec<CommitLink> {
    let repository = repo.origin_url().as_deref().and_then(normalize_remote);
    let mut links = import_notes(repo, repository.as_deref());
    links.extend(import_checkpoints(repo, repository.as_deref(), since));
    links
}

/// One link per session and commit. A link found in the transcript wins over
/// one read from the repository, and files and reviews are merged.
#[must_use]
pub fn dedupe(links: Vec<CommitLink>) -> Vec<CommitLink> {
    let mut out: Vec<CommitLink> = Vec::new();
    for link in links {
        match out.iter_mut().find(|l| l.key() == link.key()) {
            Some(kept) => {
                if kept.origin != LinkOrigin::Detected && link.origin == LinkOrigin::Detected {
                    let older = std::mem::replace(kept, link);
                    absorb(kept, older);
                } else {
                    absorb(kept, link);
                }
            }
            None => out.push(link),
        }
    }
    out
}

fn absorb(kept: &mut CommitLink, other: CommitLink) {
    for file in other.files {
        if !kept.files.iter().any(|f| f.path == file.path) {
            kept.files.push(file);
        }
    }
    for url in other.pull_requests {
        if !kept.pull_requests.contains(&url) {
            kept.pull_requests.push(url);
        }
    }
    kept.turns_from = kept.turns_from.or(other.turns_from);
    kept.turns_to = kept.turns_to.or(other.turns_to);
    kept.repository = kept.repository.take().or(other.repository);
}
