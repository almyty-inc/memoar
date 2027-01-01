use super::synthetic::{Claude, Codex};
use crate::read_trail;
use crate::trail::{EventKind, LineRange, printed_commits, printed_reviews};

fn kinds(source: &str, text: &str) -> Vec<EventKind> {
    read_trail(source, text)
        .expect("a source the crate reads")
        .events
        .into_iter()
        .map(|e| e.kind)
        .collect()
}

#[test]
fn claude_code_edits_carry_the_new_side_of_their_hunks() {
    let mut claude = Claude::new("s-1", "/work/repo");
    claude.edit(
        "2026-05-01T10:00:00Z",
        "/work/repo/src/a.rs",
        &[(4, 3), (20, 0)],
    );
    claude.create("2026-05-01T10:01:00Z", "/work/repo/src/new.rs", 12);
    claude.read_file("2026-05-01T10:02:00Z", "/work/repo/src/other.rs");
    let trail = read_trail("claude-code", &claude.text()).expect("read");
    assert_eq!(trail.native_session_id, "s-1");
    assert_eq!(trail.cwd.as_deref(), Some("/work/repo"));
    assert_eq!(trail.model.as_deref(), Some("claude-example-1"));
    assert_eq!(
        trail.events.into_iter().map(|e| e.kind).collect::<Vec<_>>(),
        vec![
            EventKind::Edit {
                path: "/work/repo/src/a.rs".to_string(),
                ranges: vec![LineRange { start: 4, end: 6 }],
            },
            EventKind::Edit {
                path: "/work/repo/src/new.rs".to_string(),
                ranges: vec![LineRange { start: 1, end: 12 }],
            },
        ]
    );
}

#[test]
fn claude_code_commits_come_only_from_commands_that_commit() {
    let mut claude = Claude::new("s-2", "/work/repo");
    claude.bash(
        "2026-05-01T10:00:00Z",
        "git add -A && git commit -m 'x'",
        "[main 1a2b3c4] x\n 1 file changed",
    );
    claude.bash(
        "2026-05-01T10:01:00Z",
        "cat notes.txt",
        "[main 9f9f9f9] quoted\n",
    );
    claude.bash(
        "2026-05-01T10:02:00Z",
        "gh pr create --fill",
        "https://github.com/owner/repo/pull/42\n",
    );
    assert_eq!(
        kinds("claude-code", &claude.text()),
        vec![
            EventKind::Commit {
                sha: "1a2b3c4".to_string()
            },
            EventKind::PullRequest {
                url: "https://github.com/owner/repo/pull/42".to_string()
            },
        ]
    );
}

#[test]
fn a_claude_code_subagent_is_named_after_its_parent_and_agent() {
    let mut claude = Claude::sidechain("parent-1", "a7", "/work/repo");
    claude.edit("2026-05-01T10:00:00Z", "/work/repo/a.rs", &[(1, 1)]);
    let trail = read_trail("claude-code", &claude.text()).expect("read");
    assert_eq!(trail.native_session_id, "parent-1:agent:a7");
}

#[test]
fn codex_patches_name_files_and_shell_output_names_commits() {
    let mut codex = Codex::new("rollout-1", "/work/repo");
    codex.patch("2026-05-01T10:00:00Z", &["src/a.rs", "src/b.rs"]);
    codex.shell(
        "2026-05-01T10:01:00Z",
        "git commit -am 'x'",
        "[feature/x (root-commit) abcdef1] x\n",
    );
    codex.exec(
        "2026-05-01T10:02:00Z",
        "run('git commit -m y')",
        "[main 1234567] y\n",
    );
    codex.exec(
        "2026-05-01T10:03:00Z",
        "run('glab mr create')",
        "https://gitlab.example.com/group/sub/repo/-/merge_requests/7\n",
    );
    let trail = read_trail("codex", &codex.text()).expect("read");
    assert_eq!(trail.native_session_id, "rollout-1");
    assert_eq!(trail.model.as_deref(), Some("gpt-example"));
    let kinds: Vec<EventKind> = trail.events.into_iter().map(|e| e.kind).collect();
    assert_eq!(
        kinds,
        vec![
            EventKind::Edit {
                path: "src/a.rs".to_string(),
                ranges: Vec::new()
            },
            EventKind::Edit {
                path: "src/b.rs".to_string(),
                ranges: Vec::new()
            },
            EventKind::Commit {
                sha: "abcdef1".to_string()
            },
            EventKind::Commit {
                sha: "1234567".to_string()
            },
            EventKind::PullRequest {
                url: "https://gitlab.example.com/group/sub/repo/-/merge_requests/7".to_string()
            },
        ]
    );
}

#[test]
fn a_patch_inside_a_shell_call_counts_as_an_edit() {
    let mut codex = Codex::new("rollout-2", "/work/repo");
    codex.shell(
        "2026-05-01T10:00:00Z",
        "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: docs/x.md\n+a\n*** End Patch\nEOF",
        "Done",
    );
    assert_eq!(
        kinds("codex", &codex.text()),
        vec![EventKind::Edit {
            path: "docs/x.md".to_string(),
            ranges: Vec::new()
        }]
    );
}

#[test]
fn printed_commits_and_reviews_are_recognized() {
    assert_eq!(printed_commits("[main 0123abc] s\n"), vec!["0123abc"]);
    assert_eq!(
        printed_commits("[detached HEAD 0123abcd] s\n"),
        vec!["0123abcd"]
    );
    assert!(printed_commits("[main] no id\n[x 0123abc]no space\n").is_empty());
    assert_eq!(
        printed_reviews("see https://github.com/o/r/pull/9 and https://github.com/o/r/pull/9"),
        vec!["https://github.com/o/r/pull/9"]
    );
}

#[test]
fn unknown_sources_and_broken_lines_are_harmless() {
    assert!(read_trail("other-agent", "{}").is_none());
    let trail = read_trail("claude-code", "not json\n{\"type\":\"user\"}\n").expect("read");
    assert!(!trail.touches_code());
}
