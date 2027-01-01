use super::fixture_repo::{FixtureRepo, at};
use super::synthetic::{Claude, Codex};
use crate::link::{LinkOrigin, LinkedRange};
use crate::{TraceRecord, link_transcript};

fn lines(n: usize) -> String {
    (1..=n).map(|i| format!("line {i}\n")).collect()
}

#[test]
fn a_claude_code_session_links_the_commits_it_made_and_the_ones_made_of_its_edits() {
    let repo = FixtureRepo::new();
    let root = repo.path();
    let root_text = root.to_string_lossy().into_owned();
    repo.write("README.md", "readme\n");
    repo.commit("start", at("2026-05-01T09:00:00Z"));

    repo.write("src/a.rs", &lines(5));
    let own = repo.commit("session commit", at("2026-05-01T10:05:00Z"));
    repo.write("other.rs", "unrelated\n");
    let unrelated = repo.commit("someone else", at("2026-05-01T10:30:00Z"));
    repo.write("src/a.rs", &format!("{}added\n", lines(5)));
    let later = repo.commit("human commits the edit", at("2026-05-01T11:00:00Z"));
    repo.write("src/a.rs", &format!("{}added\nmuch later\n", lines(5)));
    let too_late = repo.commit("next day", at("2026-05-01T15:00:00Z"));

    let mut claude = Claude::new("cc-session", &root_text);
    claude.create("2026-05-01T10:00:00Z", &format!("{root_text}/src/a.rs"), 5);
    claude.bash(
        "2026-05-01T10:05:00Z",
        "git add src/a.rs && git commit -m 'session commit'",
        &format!("[main {}] session commit\n", &own[..7]),
    );
    claude.bash(
        "2026-05-01T10:06:00Z",
        "gh pr create --fill",
        "https://github.com/owner/repo/pull/7\n",
    );
    claude.edit("2026-05-01T10:40:00Z", "src/a.rs", &[(6, 1)]);

    let (found, links) = link_transcript("claude-code", &claude.text()).expect("a repository");
    assert_eq!(found.root(), root.as_path());
    let shas: Vec<&str> = links.iter().map(|l| l.commit_sha.as_str()).collect();
    assert_eq!(shas, vec![own.as_str(), later.as_str()]);
    assert!(!shas.contains(&unrelated.as_str()) && !shas.contains(&too_late.as_str()));

    let first = &links[0];
    assert_eq!(first.origin, LinkOrigin::Detected);
    assert_eq!(
        first.repository.as_deref(),
        Some("https://example.com/owner/repo")
    );
    assert_eq!(first.files.len(), 1);
    assert_eq!(first.files[0].path, "src/a.rs");
    assert_eq!(
        first.files[0].ranges,
        vec![LinkedRange {
            start_line: 1,
            end_line: 5
        }]
    );
    assert_eq!(first.turns_from, Some(at("2026-05-01T10:00:00Z")));
    assert_eq!(first.turns_to, Some(at("2026-05-01T10:05:00Z")));
    assert_eq!(
        first.pull_requests,
        vec!["https://github.com/owner/repo/pull/7"]
    );

    let second = &links[1];
    assert_eq!(
        second.files[0].ranges,
        vec![LinkedRange {
            start_line: 6,
            end_line: 6
        }]
    );
    assert_eq!(second.turns_from, Some(at("2026-05-01T10:40:00Z")));

    let trace = first.trace.as_ref().expect("a trace record");
    let reread = TraceRecord::parse(&trace.to_json().expect("json")).expect("valid record");
    assert_eq!(reread.git_revision(), Some(own.as_str()));
}

#[test]
fn a_codex_session_links_its_commit_with_paths_relative_to_its_directory() {
    let repo = FixtureRepo::new();
    let root_text = repo.path().to_string_lossy().into_owned();
    repo.write("README.md", "readme\n");
    repo.commit("start", at("2026-05-01T09:00:00Z"));
    repo.write("pkg/b.rs", &lines(3));
    repo.write("pkg/c.rs", &lines(2));
    let own = repo.commit("codex commit", at("2026-05-01T10:10:00Z"));

    let mut codex = Codex::new("rollout-9", &format!("{root_text}/pkg"));
    codex.patch("2026-05-01T10:00:00Z", &["b.rs"]);
    codex.shell(
        "2026-05-01T10:10:00Z",
        "git add -A && git commit -m 'codex commit'",
        &format!("[main {}] codex commit\n", &own[..8]),
    );
    let (_, links) = link_transcript("codex", &codex.text()).expect("a repository");
    assert_eq!(links.len(), 1);
    let link = &links[0];
    assert_eq!(link.commit_sha, own);
    assert_eq!(link.native_session_id, "rollout-9");
    let paths: Vec<&str> = link.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, vec!["pkg/b.rs", "pkg/c.rs"]);
    // The session edited b.rs, so it gets the commit's lines. It only
    // committed c.rs.
    assert_eq!(
        link.files[0].ranges,
        vec![LinkedRange {
            start_line: 1,
            end_line: 3
        }]
    );
    assert!(link.files[1].ranges.is_empty());
    let model = link
        .trace
        .as_ref()
        .and_then(|t| t.files[0].conversations[0].contributor.clone());
    assert_eq!(
        model.and_then(|c| c.model_id).as_deref(),
        Some("openai/gpt-example")
    );
}

#[test]
fn a_session_outside_any_repository_links_nothing() {
    let dir = tempfile::tempdir().expect("temp dir");
    let cwd = dir.path().to_string_lossy().into_owned();
    let mut claude = Claude::new("no-repo", &cwd);
    claude.edit("2026-05-01T10:00:00Z", &format!("{cwd}/a.rs"), &[(1, 1)]);
    assert!(link_transcript("claude-code", &claude.text()).is_none());
}

#[test]
fn a_printed_commit_the_repository_does_not_have_is_ignored() {
    let repo = FixtureRepo::new();
    let root_text = repo.path().to_string_lossy().into_owned();
    repo.write("README.md", "readme\n");
    repo.commit("start", at("2026-05-01T09:00:00Z"));
    let mut claude = Claude::new("ghost", &root_text);
    claude.bash(
        "2026-05-01T10:00:00Z",
        "git commit -m x",
        "[main 0000000] x\n",
    );
    let (_, links) = link_transcript("claude-code", &claude.text()).expect("a repository");
    assert!(links.is_empty());
}
