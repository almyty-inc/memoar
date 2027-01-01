//! A throwaway git repository with commits at fixed times. The user's own git
//! configuration is kept out, so hooks and signing never run.

use chrono::{DateTime, Utc};
use std::path::{Path, PathBuf};
use std::process::Command;
use tempfile::TempDir;

pub struct FixtureRepo {
    dir: TempDir,
}

impl FixtureRepo {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let repo = Self { dir };
        repo.git(&["init", "-q", "-b", "main"]);
        repo.git(&["config", "user.name", "Fixture"]);
        repo.git(&["config", "user.email", "fixture@example.com"]);
        repo.git(&["config", "commit.gpgsign", "false"]);
        repo.git(&[
            "remote",
            "add",
            "origin",
            "https://user:secret@Example.com/owner/repo.git",
        ]);
        repo
    }

    pub fn path(&self) -> PathBuf {
        self.dir.path().canonicalize().expect("canonical path")
    }

    pub fn write(&self, relative: &str, content: &str) {
        let path = self.dir.path().join(relative);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("create dirs");
        }
        std::fs::write(path, content).expect("write file");
    }

    /// Stage everything and commit at `at`. Returns the full commit id.
    pub fn commit(&self, message: &str, at: DateTime<Utc>) -> String {
        self.git(&["add", "-A"]);
        let date = at.to_rfc3339();
        let status = self
            .command(&["commit", "-q", "--allow-empty", "-m", message])
            .env("GIT_AUTHOR_DATE", &date)
            .env("GIT_COMMITTER_DATE", &date)
            .status()
            .expect("git commit");
        assert!(status.success(), "git commit failed");
        self.git(&["rev-parse", "HEAD"]).trim().to_string()
    }

    /// Commit `files` on an orphan branch, then return to `main`. Call it only
    /// with everything on `main` committed: the work tree is cleared and
    /// `main`'s files come back from the checkout.
    pub fn orphan_branch(&self, branch: &str, files: &[(&str, &str)], at: DateTime<Utc>) {
        self.git(&["checkout", "-q", "--orphan", branch]);
        self.git(&["rm", "-rqf", "--cached", "."]);
        clear_work_tree(self.dir.path());
        for (path, content) in files {
            self.write(path, content);
        }
        self.commit("metadata", at);
        self.git(&["checkout", "-q", "-f", "main"]);
    }

    pub fn git(&self, args: &[&str]) -> String {
        let out = self.command(args).output().expect("git runs");
        assert!(out.status.success(), "git {args:?} failed");
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new("git");
        command
            .arg("-C")
            .arg(self.dir.path())
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1");
        command
    }
}

/// Remove every entry but `.git`.
fn clear_work_tree(dir: &Path) {
    for entry in std::fs::read_dir(dir).expect("read dir").flatten() {
        if entry.file_name() == ".git" {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            std::fs::remove_dir_all(path).expect("remove dir");
        } else {
            std::fs::remove_file(path).expect("remove file");
        }
    }
}

pub fn at(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .expect("timestamp")
        .with_timezone(&Utc)
}
