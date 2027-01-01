//! `memoar commits` over a synthetic Claude Code transcript and repository.

use super::mock::configured_paths;
use crate::args::PolicyArgs;
use crate::capture_policy::policy;
use crate::commits::{CommitsArgs, commits};
use serde_json::json;
use std::path::Path;
use std::process::Command;

fn git(dir: &Path, args: &[&str], date: Option<&str>) -> String {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1");
    if let Some(date) = date {
        command
            .env("GIT_AUTHOR_DATE", date)
            .env("GIT_COMMITTER_DATE", date);
    }
    let out = command.output().expect("git runs");
    assert!(out.status.success(), "git {args:?}");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// A repository with one commit, and a transcript of the session that made it.
fn session_and_repo(home: &Path, repo: &Path) -> String {
    std::fs::create_dir_all(repo.join("src")).unwrap();
    git(repo, &["init", "-q", "-b", "main"], None);
    git(repo, &["config", "user.name", "Fixture"], None);
    git(repo, &["config", "user.email", "fixture@example.com"], None);
    std::fs::write(repo.join("src/a.rs"), "one\ntwo\n").unwrap();
    git(repo, &["add", "-A"], None);
    let date = Some("2026-05-01T10:05:00Z");
    git(repo, &["commit", "-q", "-m", "session commit"], date);
    let sha = git(repo, &["rev-parse", "HEAD"], None);
    let cwd = repo.canonicalize().unwrap().to_string_lossy().into_owned();
    let lines = [
        json!({ "sessionId": "cli-session", "cwd": cwd, "timestamp": "2026-05-01T10:00:00Z",
                "type": "assistant", "message": { "role": "assistant", "model": "claude-example-1",
                "content": [{ "type": "tool_use", "id": "t1", "name": "Bash",
                              "input": { "command": "git commit -m 'session commit'" } }] } }),
        json!({ "sessionId": "cli-session", "cwd": cwd, "timestamp": "2026-05-01T10:05:00Z",
                "type": "user", "toolUseResult": { "stdout": format!("[main {}] session commit", &sha[..7]) },
                "message": { "role": "user", "content": [
                    { "type": "tool_result", "tool_use_id": "t1", "content": "ok" }] } }),
    ];
    let project = home.join(".claude/projects/synthetic");
    std::fs::create_dir_all(&project).unwrap();
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    std::fs::write(project.join("cli-session.jsonl"), text).unwrap();
    sha
}

fn args(since: &str) -> CommitsArgs {
    CommitsArgs {
        since: Some(since.to_owned()),
        sources: vec!["claude-code".to_owned()],
        list: true,
        no_notes: false,
    }
}

#[test]
fn commits_links_a_session_to_the_commit_it_made() {
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, "http://127.0.0.1:9/v1");
    let repo = temp.path().join("repo");
    let sha = session_and_repo(&paths.home, &repo);

    let data = commits(&args("all"), &paths).unwrap().data;
    assert_eq!(data["links"], 1, "{data}");
    assert_eq!(data["byOrigin"]["detected"], 1);
    assert_eq!(data["repositories"][0]["notesEnabled"], false);
    let link = &data["linkList"][0];
    assert_eq!(link["commitSha"], sha.as_str());
    assert_eq!(link["nativeSessionId"], "cli-session");
    assert_eq!(link["files"][0]["path"], "src/a.rs");
    assert!(
        link.get("trace").is_none(),
        "the list leaves the record out"
    );
    assert!(git(&repo, &["notes", "--ref=agent-trace", "list"], None).is_empty());
}

#[test]
fn commits_writes_notes_only_to_a_repository_that_opted_in() {
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, "http://127.0.0.1:9/v1");
    let repo = temp.path().join("repo");
    let sha = session_and_repo(&paths.home, &repo);
    git(&repo, &["config", "memoar.traceNotes", "true"], None);

    let data = commits(&args("all"), &paths).unwrap().data;
    assert_eq!(data["repositories"][0]["notesWritten"], 1);
    let note = git(&repo, &["notes", "--ref=agent-trace", "show", &sha], None);
    assert!(note.contains("\"version\":\"0.1.0\""));
}

#[test]
fn commits_leaves_out_workspaces_the_capture_policy_excludes() {
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, "http://127.0.0.1:9/v1");
    let repo = temp.path().join("repo");
    session_and_repo(&paths.home, &repo);
    let pattern = format!("{}/**", repo.canonicalize().unwrap().display());
    let excluded = PolicyArgs {
        exclude: vec![pattern],
        ..PolicyArgs::default()
    };
    policy(&excluded, &paths).unwrap();

    let data = commits(&args("all"), &paths).unwrap().data;
    assert_eq!(data["excludedByPolicy"], 1);
    assert_eq!(data["links"], 0);
}

#[test]
fn commits_refuses_a_source_it_does_not_read() {
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, "http://127.0.0.1:9/v1");
    let mut unknown = args("all");
    unknown.sources = vec!["chatgpt-web".to_owned()];
    assert!(commits(&unknown, &paths).is_err());
}
