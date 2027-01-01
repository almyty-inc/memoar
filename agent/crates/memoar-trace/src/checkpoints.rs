//! Checkpoint metadata that another tool keeps in a branch of the repository.
//!
//! The format: a commit names a checkpoint in a `<Name>-Checkpoint: <hex id>`
//! trailer. The metadata branch holds `<id[..2]>/<id[2..]>/metadata.json`, a
//! summary that lists per-session `metadata.json` files in numbered folders.
//! A session file names the agent, its own session id, the model and the
//! files it touched. Nothing else is read: transcripts and prompts on that
//! branch stay where they are.
//!
//! The branch name appears in `METADATA_BRANCH` and nowhere else. The trailer
//! key is derived from it.

use crate::emit::trace_for;
use crate::git::Repo;
use crate::link::{CommitLink, LinkOrigin, LinkedFile};
use crate::notes::source_for;
use chrono::{DateTime, Utc};
use serde_json::Value;

/// The metadata branch of the one checkpoint format known so far.
const METADATA_BRANCH: &str = "entire/checkpoints/v1";

/// The highest numbered session folder probed when a summary lists none.
const MAX_PROBED_SESSIONS: usize = 32;

/// The trailer that names a checkpoint: the branch's first segment,
/// capitalized, then `-Checkpoint`.
#[must_use]
pub fn trailer_key() -> String {
    let name = METADATA_BRANCH.split('/').next().unwrap_or_default();
    let mut chars = name.chars();
    let capitalized: String = chars
        .next()
        .map(|c| c.to_ascii_uppercase().to_string() + chars.as_str())
        .unwrap_or_default();
    format!("{capitalized}-Checkpoint")
}

/// The refs the metadata branch can be read from: the local branch, then the
/// copy fetched from `origin`.
#[must_use]
pub fn branch_refs() -> [String; 2] {
    [
        format!("refs/heads/{METADATA_BRANCH}"),
        format!("refs/remotes/origin/{METADATA_BRANCH}"),
    ]
}

/// Links from checkpoint metadata, for commits since `since` (all when
/// `None`). A repository without the metadata branch costs one ref lookup.
#[must_use]
pub fn import_checkpoints(
    repo: &Repo,
    repository: Option<&str>,
    since: Option<DateTime<Utc>>,
) -> Vec<CommitLink> {
    let Some(branch) = branch_refs().into_iter().find(|r| repo.has_ref(r)) else {
        return Vec::new();
    };
    let mut links = Vec::new();
    for (sha, ids) in repo.trailer_log(&trailer_key(), since) {
        let Ok(info) = repo.commit(&sha) else {
            continue;
        };
        for id in ids.iter().filter(|id| valid_id(id)) {
            let shard = format!("{}/{}", &id[..2], &id[2..]);
            let Some(summary) = json_at(repo, &branch, &format!("{shard}/metadata.json")) else {
                continue;
            };
            for path in session_files(repo, &branch, &shard, &summary) {
                let Some(session) = json_at(repo, &branch, &path) else {
                    continue;
                };
                if let Some(link) = link_for(&session, &info, repository) {
                    links.push(link);
                }
            }
        }
    }
    links
}

fn link_for(
    session: &Value,
    info: &crate::git::CommitInfo,
    repository: Option<&str>,
) -> Option<CommitLink> {
    let tool = source_for(session.get("agent")?.as_str()?)?;
    let native = session.get("session_id")?.as_str()?.trim();
    if native.is_empty() {
        return None;
    }
    let touched: Vec<&str> = session
        .get("files_touched")
        .and_then(Value::as_array)
        .map(|files| files.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let files = info
        .files
        .iter()
        .filter(|f| touched.is_empty() || touched.contains(&f.as_str()))
        .map(|path| LinkedFile {
            path: path.clone(),
            ranges: Vec::new(),
        })
        .collect();
    let mut link = CommitLink {
        tool,
        native_session_id: native.to_string(),
        commit_sha: info.sha.clone(),
        repository: repository.map(str::to_string),
        committed_at: info.committed_at,
        turns_from: None,
        turns_to: None,
        files,
        pull_requests: Vec::new(),
        origin: LinkOrigin::Checkpoint,
        trace: None,
    };
    let model = session
        .get("model")
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty());
    link.trace = trace_for(&link, model);
    Some(link)
}

/// The per-session metadata files of a checkpoint: those the summary lists,
/// or the numbered folders that exist.
fn session_files(repo: &Repo, branch: &str, shard: &str, summary: &Value) -> Vec<String> {
    let listed: Vec<String> = summary
        .get("sessions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| s.get("metadata").and_then(Value::as_str))
        .map(|p| p.trim_start_matches('/').to_string())
        .filter(|p| safe_path(p) && p.starts_with(shard))
        .collect();
    if !listed.is_empty() {
        return listed;
    }
    let mut found = Vec::new();
    for n in 0..=MAX_PROBED_SESSIONS {
        let path = format!("{shard}/{n}/metadata.json");
        if repo.show_file(branch, &path).is_some() {
            found.push(path);
        } else if n > 0 {
            break;
        }
    }
    found
}

fn json_at(repo: &Repo, branch: &str, path: &str) -> Option<Value> {
    serde_json::from_str(&repo.show_file(branch, path)?).ok()
}

/// A checkpoint id is hex. Anything else could walk out of the branch's tree.
fn valid_id(id: &str) -> bool {
    (12..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn safe_path(path: &str) -> bool {
    !path.split('/').any(|part| part.is_empty() || part == "..")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
}

#[cfg(test)]
pub(crate) fn metadata_branch() -> &'static str {
    METADATA_BRANCH
}
