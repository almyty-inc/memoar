//! Walk the transcripts capture reads, and link each session that ran in a
//! git repository to the commits it produced.
//!
//! The capture policy applies as it does to capture: a transcript older than
//! the window, or from a workspace the policy leaves out, is not read for
//! links either.

use chrono::{DateTime, Utc};
use memoar_connectors::{OperatingSystem, files_for_source, source};
use memoar_daemon::{CapturePolicy, Verdict};
use memoar_trace::{CommitLink, Repo, dedupe, detect, import_repository, read_trail};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

/// Transcripts larger than this are not read for links. Capture uploads them
/// in appends, and a session that long is read again once it is captured.
const MAX_TRANSCRIPT_BYTES: u64 = 512 * 1024 * 1024;

pub(crate) struct RepoLinks {
    pub(crate) repo: Repo,
    pub(crate) links: Vec<CommitLink>,
}

#[derive(Default)]
pub(crate) struct Scan {
    pub(crate) transcripts: usize,
    pub(crate) excluded: usize,
    pub(crate) outside_git: usize,
    pub(crate) repos: BTreeMap<PathBuf, RepoLinks>,
}

pub(crate) fn scan(
    home: &Path,
    sources: &[&str],
    policy: &CapturePolicy,
    since: Option<DateTime<Utc>>,
) -> Scan {
    let mut result = Scan::default();
    let mut repos_by_cwd: HashMap<String, Option<Repo>> = HashMap::new();
    for id in sources {
        let Some(spec) = source(id) else {
            continue;
        };
        let Ok(files) = files_for_source(spec, home, OperatingSystem::current()) else {
            continue;
        };
        for path in files {
            let Some(text) = read_recent(&path, since) else {
                continue;
            };
            let Some(trail) = read_trail(id, &text) else {
                continue;
            };
            if !trail.touches_code() {
                continue;
            }
            result.transcripts += 1;
            if policy.by_project(trail.cwd.as_deref()) != Verdict::Capture {
                result.excluded += 1;
                continue;
            }
            let Some(cwd) = trail.cwd.clone() else {
                continue;
            };
            let repo = repos_by_cwd
                .entry(cwd.clone())
                .or_insert_with(|| Repo::discover(Path::new(&cwd)));
            let Some(repo) = repo.clone() else {
                result.outside_git += 1;
                continue;
            };
            let links = detect(&trail, &repo);
            result
                .repos
                .entry(repo.root().to_path_buf())
                .or_insert_with(|| RepoLinks {
                    repo,
                    links: Vec::new(),
                })
                .links
                .extend(links);
        }
    }
    for entry in result.repos.values_mut() {
        let mut links = std::mem::take(&mut entry.links);
        links.extend(import_repository(&entry.repo, since));
        entry.links = dedupe(links);
    }
    result
}

/// The transcript's text, if it changed since `since` and is not too large.
fn read_recent(path: &Path, since: Option<DateTime<Utc>>) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_TRANSCRIPT_BYTES {
        return None;
    }
    if let (Some(since), Ok(modified)) = (since, meta.modified())
        && DateTime::<Utc>::from(modified) < since
    {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}
