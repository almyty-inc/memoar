//! Git, through the `git` binary, for reads.
//!
//! Every command runs with `GIT_OPTIONAL_LOCKS=0`, so a read never refreshes
//! the index behind the user's back, and without a terminal prompt. The one
//! write, `add_note`, exists for the opt-in notes export and is called by
//! nothing else.

use crate::error::TraceError;
use crate::hunks::added_lines;
use crate::trail::LineRange;
use chrono::{DateTime, Utc};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

/// A commit as the linker needs it: no message, no content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitInfo {
    pub sha: String,
    pub committed_at: DateTime<Utc>,
    /// Paths relative to the repository root, as the first-parent diff names them.
    pub files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repo {
    root: PathBuf,
}

impl Repo {
    /// The repository that contains `dir`, if `dir` is inside one.
    #[must_use]
    pub fn discover(dir: &Path) -> Option<Self> {
        if !dir.is_dir() {
            return None;
        }
        let out = run(dir, &["rev-parse", "--show-toplevel"], None).ok()?;
        let root = stdout_if_ok(&out)?;
        Some(Self {
            root: PathBuf::from(root.trim()),
        })
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The full id of a commit named by a prefix, if the repository has it.
    #[must_use]
    pub fn resolve_commit(&self, prefix: &str) -> Option<String> {
        if prefix.len() < 7 || !prefix.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let spec = format!("{prefix}^{{commit}}");
        self.maybe(&["rev-parse", "--verify", "--quiet", &spec])
            .map(|s| s.trim().to_string())
            .filter(|s| s.len() == 40)
    }

    /// When a commit was made and which files it changed.
    pub fn commit(&self, sha: &str) -> Result<CommitInfo, TraceError> {
        let head = self.read(&["show", "-s", "--format=%H%x00%cI", sha])?;
        let mut fields = head.trim().split('\0');
        let (Some(full), Some(date)) = (fields.next(), fields.next()) else {
            return Err(git_error("show", "unexpected format"));
        };
        let committed_at = DateTime::parse_from_rfc3339(date)
            .map_err(|_| git_error("show", "unexpected date"))?
            .with_timezone(&Utc);
        let names = self.read(&[
            "diff-tree",
            "--no-commit-id",
            "--root",
            "-r",
            "--name-only",
            "-z",
            "-m",
            "--first-parent",
            sha,
        ])?;
        let mut files: Vec<String> = names
            .split('\0')
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        files.dedup();
        Ok(CommitInfo {
            sha: full.to_string(),
            committed_at,
            files,
        })
    }

    /// Commits on any ref whose committer date falls in the window, newest first.
    pub fn commits_between(
        &self,
        since: DateTime<Utc>,
        until: DateTime<Utc>,
    ) -> Result<Vec<String>, TraceError> {
        let since = format!("--since={}", since.to_rfc3339());
        let until = format!("--until={}", until.to_rfc3339());
        let out = self.read(&["log", "--all", "--no-merges", "--format=%H", &since, &until])?;
        Ok(out.lines().map(str::to_string).collect())
    }

    /// The URL of `origin`, if the repository has one.
    #[must_use]
    pub fn origin_url(&self) -> Option<String> {
        self.maybe(&["config", "--get", "remote.origin.url"])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    /// A boolean from the repository's own configuration. Unset is false.
    #[must_use]
    pub fn config_flag(&self, key: &str) -> bool {
        self.maybe(&["config", "--type=bool", "--get", key])
            .is_some_and(|s| s.trim() == "true")
    }

    /// Whether a ref such as `refs/notes/x` or a branch name exists.
    #[must_use]
    pub fn has_ref(&self, name: &str) -> bool {
        self.maybe(&["rev-parse", "--verify", "--quiet", name])
            .is_some()
    }

    /// The commits that carry a note under `notes_ref`.
    #[must_use]
    pub fn noted_commits(&self, notes_ref: &str) -> Vec<String> {
        let reference = format!("--ref={notes_ref}");
        self.maybe(&["notes", &reference, "list"])
            .map(|out| {
                out.lines()
                    .filter_map(|l| l.split_whitespace().nth(1))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The note a commit carries under `notes_ref`.
    #[must_use]
    pub fn note(&self, notes_ref: &str, sha: &str) -> Option<String> {
        let reference = format!("--ref={notes_ref}");
        self.maybe(&["notes", &reference, "show", sha])
    }

    /// A file at a revision, such as `branch:path/metadata.json`.
    #[must_use]
    pub fn show_file(&self, revision: &str, path: &str) -> Option<String> {
        self.maybe(&["show", &format!("{revision}:{path}")])
    }

    /// Every commit on any ref since `since` that carries the trailer `key`,
    /// with the trailer's values.
    #[must_use]
    pub fn trailer_log(
        &self,
        key: &str,
        since: Option<DateTime<Utc>>,
    ) -> Vec<(String, Vec<String>)> {
        let format = format!("--format=%H%x1f%(trailers:key={key},valueonly,separator=%x1f)%x1e");
        let since = since.map(|t| format!("--since={}", t.to_rfc3339()));
        let mut args = vec!["log", "--all", format.as_str()];
        if let Some(since) = &since {
            args.push(since);
        }
        let Some(out) = self.maybe(&args) else {
            return Vec::new();
        };
        out.split('\u{1e}')
            .filter_map(|entry| {
                let mut fields = entry.trim().split('\u{1f}');
                let sha = fields.next().filter(|s| s.len() == 40)?.to_string();
                let values: Vec<String> = fields
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string)
                    .collect();
                (!values.is_empty()).then_some((sha, values))
            })
            .collect()
    }

    /// The added line ranges of a commit per path, from its first-parent diff.
    pub fn added_lines(&self, sha: &str) -> Result<BTreeMap<String, Vec<LineRange>>, TraceError> {
        let diff = self.read(&[
            "-c",
            "core.quotePath=false",
            "show",
            "--format=",
            "-U0",
            "--no-color",
            "--no-prefix",
            "--no-ext-diff",
            "--first-parent",
            "-m",
            sha,
        ])?;
        Ok(added_lines(&diff))
    }

    /// Attach `body` as the note of `sha` under `notes_ref`, replacing one
    /// that is there. Only the opt-in notes export calls this.
    pub fn add_note(&self, notes_ref: &str, sha: &str, body: &str) -> Result<(), TraceError> {
        let reference = format!("--ref={notes_ref}");
        let out = run(
            &self.root,
            &["notes", &reference, "add", "-f", "-F", "-", sha],
            Some(body),
        )?;
        if out.status.success() {
            Ok(())
        } else {
            Err(git_error("notes add", &exit(&out)))
        }
    }

    fn read(&self, args: &[&str]) -> Result<String, TraceError> {
        let out = run(&self.root, args, None)?;
        stdout_if_ok(&out).ok_or_else(|| git_error(args[0], &exit(&out)))
    }

    fn maybe(&self, args: &[&str]) -> Option<String> {
        run(&self.root, args, None)
            .ok()
            .and_then(|out| stdout_if_ok(&out))
    }
}

fn run(dir: &Path, args: &[&str], input: Option<&str>) -> Result<Output, TraceError> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let (Some(body), Some(mut stdin)) = (input, child.stdin.take()) {
        stdin.write_all(body.as_bytes())?;
    }
    Ok(child.wait_with_output()?)
}

fn stdout_if_ok(out: &Output) -> Option<String> {
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The exit status only. Git's stderr can quote paths and refs, and these
/// errors go to logs.
fn exit(out: &Output) -> String {
    match out.status.code() {
        Some(code) => format!("exit status {code}"),
        None => "terminated by a signal".to_string(),
    }
}

fn git_error(command: &str, reason: &str) -> TraceError {
    TraceError::Git {
        command: command.to_string(),
        reason: reason.to_string(),
    }
}
