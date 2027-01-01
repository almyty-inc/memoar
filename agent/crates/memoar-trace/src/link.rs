//! A link between a session and a commit, in the shape the agent uploads
//! (`CommitLinkUpload.links[]` in the contract).
//!
//! It carries ids, paths, line numbers, times and review URLs. Nothing in it
//! is file content or transcript text.

use crate::record::TraceRecord;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LinkOrigin {
    /// Found by reading the session's own transcript against the repository.
    Detected,
    /// Read from an Agent Trace record already in the repository.
    TraceRecord,
    /// Read from checkpoint metadata another tool keeps in the repository.
    Checkpoint,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitLink {
    pub tool: String,
    pub native_session_id: String,
    pub commit_sha: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    pub committed_at: DateTime<Utc>,
    /// The first and last moment of the turns that produced the commit. The
    /// server maps them to turn ordinals.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns_from: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns_to: Option<DateTime<Utc>>,
    pub files: Vec<LinkedFile>,
    #[serde(default)]
    pub pull_requests: Vec<String>,
    pub origin: LinkOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace: Option<TraceRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedFile {
    pub path: String,
    #[serde(default)]
    pub ranges: Vec<LinkedRange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedRange {
    pub start_line: u32,
    pub end_line: u32,
}

impl CommitLink {
    /// The key one session and one commit share. A session links to a commit
    /// once, whatever found it.
    #[must_use]
    pub fn key(&self) -> (String, String, String) {
        (
            self.tool.clone(),
            self.native_session_id.clone(),
            self.commit_sha.clone(),
        )
    }
}

/// A remote URL in one canonical form, `https://host/owner/repo`, with any
/// user name, password or token removed. Local paths have no canonical form.
#[must_use]
pub fn normalize_remote(url: &str) -> Option<String> {
    let url = url.trim();
    let (host, path) = if let Some(rest) = url.split_once("://").map(|(_, rest)| rest) {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?;
        let host = host.split(':').next()?;
        (host, path)
    } else if let Some((user_host, path)) = url.split_once(':') {
        // scp-like: `git@host:owner/repo.git`. A Windows drive is not a host.
        if user_host.len() <= 1 || path.starts_with('\\') || url.starts_with('/') {
            return None;
        }
        (user_host.rsplit('@').next()?, path)
    } else {
        return None;
    };
    if host.is_empty() || !host.contains('.') && host != "localhost" {
        return None;
    }
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    if path.is_empty() {
        return None;
    }
    Some(format!("https://{}/{}", host.to_ascii_lowercase(), path))
}
