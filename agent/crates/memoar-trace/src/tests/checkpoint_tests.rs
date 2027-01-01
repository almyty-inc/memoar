//! Checkpoint metadata import, against a synthetic metadata branch whose name
//! and trailer come from the parser's own constant.

use super::fixture_repo::{FixtureRepo, at};
use crate::checkpoints::{metadata_branch, trailer_key};
use crate::link::LinkOrigin;
use crate::{Repo, import_checkpoints, import_repository};
use serde_json::json;

fn commit_with_checkpoint(repo: &FixtureRepo, file: &str, id: &str, when: &str) -> String {
    repo.write(file, "content\n");
    let message = format!("change {file}\n\n{}: {id}", trailer_key());
    repo.commit(&message, at(when))
}

fn fixture() -> (FixtureRepo, String, String) {
    let repo = FixtureRepo::new();
    let listed = commit_with_checkpoint(&repo, "src/a.rs", "a1b2c3d4e5f6", "2026-05-01T10:00:00Z");
    let probed = commit_with_checkpoint(&repo, "src/b.rs", "0f0e0d0c0b0a", "2026-05-01T11:00:00Z");
    commit_with_checkpoint(&repo, "src/c.rs", "../../../etc", "2026-05-01T12:00:00Z");
    let summary = json!({
        "checkpoint_id": "a1b2c3d4e5f6",
        "sessions": [{ "metadata": "/a1/b2c3d4e5f6/0/metadata.json", "prompt": "/a1/b2c3d4e5f6/0/prompt.txt" }],
    });
    let listed_session = json!({
        "session_id": "cc-checkpoint-session", "agent": "Claude Code",
        "model": "claude-example-1", "files_touched": ["src/a.rs"],
    });
    let probed_session = json!({
        "session_id": "codex-checkpoint-session", "agent": "Codex", "model": "",
        "files_touched": [],
    });
    let other_agent = json!({ "session_id": "x", "agent": "Some Other Agent" });
    let summary_text = summary.to_string();
    let listed_text = listed_session.to_string();
    let probed_text = probed_session.to_string();
    let other_text = other_agent.to_string();
    repo.orphan_branch(
        metadata_branch(),
        &[
            ("a1/b2c3d4e5f6/metadata.json", &summary_text),
            ("a1/b2c3d4e5f6/0/metadata.json", &listed_text),
            ("a1/b2c3d4e5f6/0/prompt.txt", "never read"),
            ("0f/0e0d0c0b0a/metadata.json", "{}"),
            ("0f/0e0d0c0b0a/0/metadata.json", &probed_text),
            ("0f/0e0d0c0b0a/1/metadata.json", &other_text),
        ],
        at("2026-05-01T12:30:00Z"),
    );
    (repo, listed, probed)
}

#[test]
fn checkpoint_metadata_links_the_sessions_it_names() {
    let (fixture, listed, probed) = fixture();
    let repo = Repo::discover(&fixture.path()).expect("a repository");
    let links = import_checkpoints(&repo, Some("https://example.com/owner/repo"), None);
    let found: Vec<(&str, &str, &str)> = links
        .iter()
        .map(|l| {
            (
                l.tool.as_str(),
                l.native_session_id.as_str(),
                l.commit_sha.as_str(),
            )
        })
        .collect();
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found.contains(&("claude-code", "cc-checkpoint-session", listed.as_str())));
    assert!(found.contains(&("codex", "codex-checkpoint-session", probed.as_str())));
    for link in &links {
        assert_eq!(link.origin, LinkOrigin::Checkpoint);
        assert!(link.trace.is_some());
        assert!(link.turns_from.is_none());
    }
    let claude = links
        .iter()
        .find(|l| l.tool == "claude-code")
        .expect("claude link");
    assert_eq!(claude.files.len(), 1);
    assert_eq!(claude.files[0].path, "src/a.rs");
}

#[test]
fn the_fetched_copy_of_the_branch_is_read_too() {
    let (fixture, _, _) = fixture();
    let branch = metadata_branch();
    fixture.git(&[
        "update-ref",
        &format!("refs/remotes/origin/{branch}"),
        branch,
    ]);
    fixture.git(&["branch", "-D", branch]);
    let repo = Repo::discover(&fixture.path()).expect("a repository");
    assert_eq!(import_checkpoints(&repo, None, None).len(), 2);
}

#[test]
fn a_repository_without_the_branch_imports_nothing() {
    let fixture = FixtureRepo::new();
    commit_with_checkpoint(&fixture, "a.rs", "a1b2c3d4e5f6", "2026-05-01T10:00:00Z");
    let repo = Repo::discover(&fixture.path()).expect("a repository");
    assert!(import_checkpoints(&repo, None, None).is_empty());
    assert!(import_repository(&repo, None).is_empty());
}

#[test]
fn since_limits_the_commits_read() {
    let (fixture, _, probed) = fixture();
    let repo = Repo::discover(&fixture.path()).expect("a repository");
    let links = import_checkpoints(&repo, None, Some(at("2026-05-01T10:30:00Z")));
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].commit_sha, probed);
}
