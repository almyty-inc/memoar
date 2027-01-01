use super::fixture_repo::{FixtureRepo, at};
use super::synthetic::Claude;
use crate::link::LinkOrigin;
use crate::{
    NOTES_REF, OPT_IN_KEY, Repo, import_notes, link_transcript, parse_records, write_notes,
};
use serde_json::json;

const FOREIGN: &str = include_str!("../../fixtures/spec/full-record.json");

/// A repository with one commit a Claude Code session made, and its links.
fn session_repo() -> (FixtureRepo, Repo, Vec<crate::CommitLink>) {
    let repo = FixtureRepo::new();
    let root_text = repo.path().to_string_lossy().into_owned();
    repo.write("src/a.rs", "one\ntwo\n");
    let sha = repo.commit("session commit", at("2026-05-01T10:05:00Z"));
    let mut claude = Claude::new("cc-notes", &root_text);
    claude.create("2026-05-01T10:00:00Z", &format!("{root_text}/src/a.rs"), 2);
    claude.bash(
        "2026-05-01T10:05:00Z",
        "git commit -m 'session commit'",
        &format!("[main {}] session commit\n", &sha[..7]),
    );
    let (found, links) = link_transcript("claude-code", &claude.text()).expect("a repository");
    assert_eq!(links.len(), 1);
    (repo, found, links)
}

#[test]
fn notes_are_written_only_when_the_repository_opts_in() {
    let (fixture, repo, links) = session_repo();
    assert_eq!(write_notes(&repo, &links).expect("no error"), 0);
    assert!(repo.noted_commits(NOTES_REF).is_empty());

    fixture.git(&["config", OPT_IN_KEY, "true"]);
    assert_eq!(write_notes(&repo, &links).expect("written"), 1);
    assert_eq!(write_notes(&repo, &links).expect("unchanged"), 0);
    assert_eq!(
        repo.noted_commits(NOTES_REF),
        vec![links[0].commit_sha.clone()]
    );
}

#[test]
fn a_written_note_reads_back_as_the_same_link() {
    let (fixture, repo, links) = session_repo();
    fixture.git(&["config", OPT_IN_KEY, "true"]);
    write_notes(&repo, &links).expect("written");
    let imported = import_notes(&repo, links[0].repository.as_deref());
    assert_eq!(imported.len(), 1);
    let (original, back) = (&links[0], &imported[0]);
    assert_eq!(back.origin, LinkOrigin::TraceRecord);
    assert_eq!(back.key(), original.key());
    assert_eq!(back.files, original.files);
    assert_eq!(back.turns_from, original.turns_from);
    assert_eq!(back.turns_to, original.turns_to);
    assert_eq!(back.committed_at, original.committed_at);
    assert_eq!(back.trace, original.trace);
}

#[test]
fn records_other_tools_wrote_stay_in_the_note() {
    let (fixture, repo, links) = session_repo();
    let sha = links[0].commit_sha.clone();
    let mut foreign: serde_json::Value = serde_json::from_str(FOREIGN).expect("json");
    foreign["vcs"]["revision"] = json!(sha);
    repo.add_note(NOTES_REF, &sha, &foreign.to_string())
        .expect("seed note");
    fixture.git(&["config", OPT_IN_KEY, "true"]);
    assert_eq!(write_notes(&repo, &links).expect("written"), 1);
    let records = parse_records(&repo.note(NOTES_REF, &sha).expect("note")).expect("records");
    assert_eq!(records.len(), 2);
    assert_eq!(serde_json::to_value(&records[0]).expect("value"), foreign);
}

#[test]
fn a_note_that_is_not_agent_trace_is_left_alone() {
    let (fixture, repo, links) = session_repo();
    let sha = links[0].commit_sha.clone();
    repo.add_note(NOTES_REF, &sha, "free text\n")
        .expect("seed note");
    fixture.git(&["config", OPT_IN_KEY, "true"]);
    assert_eq!(write_notes(&repo, &links).expect("skipped"), 0);
    assert_eq!(repo.note(NOTES_REF, &sha).as_deref(), Some("free text\n"));
    assert!(import_notes(&repo, None).is_empty());
}

#[test]
fn another_tools_record_links_the_session_its_url_names() {
    let (_fixture, repo, links) = session_repo();
    let sha = links[0].commit_sha.clone();
    let mut record: serde_json::Value = serde_json::from_str(FOREIGN).expect("json");
    record["vcs"]["revision"] = json!(sha);
    record["tool"] = json!({ "name": "claude-code", "version": "1.0.0" });
    record["files"][0]["conversations"][0]["related"] =
        json!([{ "type": "session", "url": "file:///home/u/.sessions/abc-123.jsonl" }]);
    repo.add_note(NOTES_REF, &sha, &record.to_string())
        .expect("seed note");
    let imported = import_notes(&repo, None);
    let sessions: Vec<(&str, &str)> = imported
        .iter()
        .map(|l| (l.tool.as_str(), l.native_session_id.as_str()))
        .collect();
    assert!(sessions.contains(&("claude-code", "abc-123")));
    assert!(sessions.contains(&("claude-code", "12345")));
}
