//! What a transcript says about the code it changed: the files its tool calls
//! edited, with line ranges where the tool result gives them, the commits its
//! shell commands created, and the pull requests they opened.
//!
//! Only the facts are kept. No file content, command text or tool output
//! leaves the reader.

use chrono::{DateTime, Utc};
use regex::Regex;
use std::sync::OnceLock;

/// One session's trail, read from its own transcript.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionTrail {
    /// The capture source, as the capture agent names it (`claude-code`).
    pub tool: String,
    /// The agent's own id for the session, as `SourceDescriptor.nativeSessionId`.
    pub native_session_id: String,
    /// The directory the session ran in.
    pub cwd: Option<String>,
    /// The last model the session named.
    pub model: Option<String>,
    pub events: Vec<TrailEvent>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrailEvent {
    pub at: DateTime<Utc>,
    pub kind: EventKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventKind {
    /// A file a tool call wrote. The path is as the tool saw it, often absolute.
    Edit {
        path: String,
        ranges: Vec<LineRange>,
    },
    /// A commit a shell command in the session created, as printed (7 to 40 hex).
    Commit { sha: String },
    /// A pull or merge request URL a shell command in the session printed.
    PullRequest { url: String },
}

/// Inclusive, 1-indexed, at the moment of the edit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct LineRange {
    pub start: u32,
    pub end: u32,
}

impl SessionTrail {
    /// Whether the transcript showed anything worth a git read.
    #[must_use]
    pub fn touches_code(&self) -> bool {
        !self.events.is_empty()
    }

    /// When the session was active, from its first to its last event.
    #[must_use]
    pub fn span(&self) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
        let first = self.events.iter().map(|e| e.at).min()?;
        let last = self.events.iter().map(|e| e.at).max()?;
        Some((first, last))
    }

    pub(crate) fn push(&mut self, at: DateTime<Utc>, kind: EventKind) {
        self.events.push(TrailEvent { at, kind });
    }
}

/// Parse an RFC 3339 timestamp from a transcript record.
pub(crate) fn timestamp(text: Option<&str>) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(text?)
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

/// Whether a shell command could have created a commit.
pub(crate) fn commits(command: &str) -> bool {
    command.contains("git") && command.contains("commit")
}

/// Whether a shell command could have printed a pull request URL.
pub(crate) fn opens_review(command: &str) -> bool {
    command.contains("gh pr") || command.contains("glab mr")
}

/// The commit ids `git commit` printed: `[main 1a2b3c4] subject`.
pub(crate) fn printed_commits(output: &str) -> Vec<String> {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    let pattern = PATTERN.get_or_init(|| {
        Regex::new(r"(?m)^\[[^\]\n]*?\s([0-9a-f]{7,40})\] ").expect("static pattern")
    });
    pattern
        .captures_iter(output)
        .map(|c| c[1].to_string())
        .collect()
}

/// Pull request and merge request URLs in a command's output.
pub(crate) fn printed_reviews(output: &str) -> Vec<String> {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    let pattern = PATTERN.get_or_init(|| {
        Regex::new(
            r"https://[A-Za-z0-9.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+/(?:pull|-/merge_requests)/[0-9]+",
        )
        .expect("static pattern")
    });
    let mut urls: Vec<String> = pattern
        .find_iter(output)
        .map(|m| m.as_str().to_string())
        .collect();
    urls.dedup();
    urls
}

/// The files an `apply_patch` envelope touches, in the order it names them.
pub(crate) fn patched_files(patch: &str) -> Vec<String> {
    const MARKERS: [&str; 4] = [
        "*** Update File: ",
        "*** Add File: ",
        "*** Delete File: ",
        "*** Move to: ",
    ];
    let mut paths = Vec::new();
    for line in patch.lines() {
        let line = line.trim_start();
        for marker in MARKERS {
            if let Some(path) = line.strip_prefix(marker) {
                let path = path.trim().to_string();
                if !path.is_empty() && !paths.contains(&path) {
                    paths.push(path);
                }
            }
        }
    }
    paths
}

/// The lines of a newly written file, as one range. Counts newlines only.
pub(crate) fn whole_file(content: &str) -> Vec<LineRange> {
    let lines = content.lines().count();
    match u32::try_from(lines) {
        Ok(0) | Err(_) => Vec::new(),
        Ok(end) => vec![LineRange { start: 1, end }],
    }
}
