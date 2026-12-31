//! Attachment files in a pass: listed from a stored conversation, fetched
//! from the credits the conversations leave, and kept once. Uses the fakes in
//! `engine_tests.rs`.

use serde_json::json;

use super::*;
use crate::account_sync::files::{FileEntry, FileRef, FileStatus};

#[path = "files_refusal_tests.rs"]
mod refusals;

const API: &str = "https://chatgpt.com/backend-api";
const SIGNED: &str = "https://files.example.invalid/f";

/// One ChatGPT conversation, `c1`, whose message attaches `files`.
fn chatgpt_with(fake: &mut Fake, files: &[(&str, u64)]) {
    signed_in(fake);
    chatgpt_list(fake, 0, &[("c1", "1")], 1);
    let attachments: Vec<_> = files
        .iter()
        .map(|(id, size)| json!({"id": id, "name": format!("{id}.png"), "size": size, "mime_type": "image/png"}))
        .collect();
    fake.json(
        &format!("{API}/conversation/c1"),
        &json!({"conversation_id": "c1", "mapping": {
            "n1": {"message": {"metadata": {"attachments": attachments}}}
        }}),
    );
}

fn download_url(id: &str) -> String {
    format!("{API}/files/download/{id}?conversation_id=c1&inline=false")
}

/// The two steps of one ChatGPT file: the link, then the signed bytes.
fn chatgpt_file(fake: &mut Fake, id: &str, bytes: &[u8]) {
    let signed = format!("{SIGNED}/{id}?sig=s");
    fake.json(
        &download_url(id),
        &json!({"status": "success", "download_url": signed}),
    );
    fake.file(&signed, bytes, "application/octet-stream");
}

fn status_of(state: &SyncState, id: &str) -> FileStatus {
    state.files[id].status.clone()
}

#[test]
fn a_chatgpt_file_is_fetched_in_two_steps_kept_and_never_fetched_again() {
    let mut fake = Fake::default();
    chatgpt_with(&mut fake, &[("file-1", 3)]);
    chatgpt_file(&mut fake, "file-1", b"PNG");
    let mut state = connected();

    let (outcome, kept) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(outcome.files, 1);
    assert_eq!(
        kept.files,
        [(
            "chatgpt-web-file".to_owned(),
            "file-1".to_owned(),
            b"PNG".to_vec(),
            // The signed host said only "bytes", so the listed type stands.
            Some("image/png".to_owned()),
            Some("file-1.png".to_owned()),
        )]
    );
    assert_eq!(status_of(&state, "file-1"), FileStatus::Fetched);
    // One conversation and two file requests, all from the same allowance.
    assert_eq!(state.fetched_today, 3);
    let link = fake
        .sent
        .iter()
        .find(|r| r.url == download_url("file-1"))
        .unwrap();
    assert!(
        link.headers.is_some(),
        "the link request carries the bearer"
    );
    let bytes = fake
        .sent
        .iter()
        .find(|r| r.url.starts_with(SIGNED))
        .unwrap();
    assert!(
        bytes.headers.is_none(),
        "the signed request carries no bearer"
    );
    assert!(bytes.binary && bytes.anonymous);

    state.backfilled = true;
    let asked = fake.asked.len();
    let (again, kept) = pass(&mut fake, &mut state, &FakeClock::at(6), Limits::default());
    assert_eq!(again.files, 0);
    assert!(kept.files.is_empty());
    assert!(
        !fake.asked[asked..]
            .iter()
            .any(|url| url.contains("/files/"))
    );
}

#[test]
fn claude_takes_the_original_asset_and_records_a_thumbnail_only_file_as_not_fetched() {
    let mut fake = Fake::default();
    let base = "https://claude.ai/api/organizations";
    fake.json(base, &json!([{"uuid": "org"}]));
    let chats = format!("{base}/org/chat_conversations");
    fake.json(
        &format!("{chats}?limit=50&offset=0"),
        &json!([{"uuid": "c1", "updated_at": "2026-12-01"}]),
    );
    let asset =
        |id: &str, kind: &str| json!({"url": format!("/api/organizations/org/files/{id}/{kind}")});
    fake.json(
        &format!("{chats}/c1?tree=True&rendering_mode=messages&render_all_tools=true"),
        &json!({"uuid": "c1", "chat_messages": [{"files_v2": [
            {"file_uuid": "f1", "file_name": "report.pdf", "file_kind": "document",
             "original_asset": asset("f1", "contents"),
             "preview_asset": asset("f1", "preview"),
             "thumbnail_asset": asset("f1", "thumbnail")},
            {"file_uuid": "f2", "file_kind": "image", "thumbnail_asset": asset("f2", "thumbnail")},
            {"file_uuid": "f3", "file_name": "notes.txt", "extracted_content": "already text"}
        ]}]}),
    );
    fake.file(
        &format!("{base}/org/files/f1/contents"),
        b"%PDF-1.7",
        "application/pdf",
    );
    let mut state = connected();
    let mut kept = Kept::default();

    let outcome = run(
        &Claude,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(3),
    );

    assert_eq!(outcome.files, 1);
    assert_eq!(kept.files[0].0, "claude-web-file");
    assert_eq!(kept.files[0].1, "f1");
    assert_eq!(kept.files[0].3.as_deref(), Some("application/pdf"));
    assert_eq!(kept.files[0].4.as_deref(), Some("report.pdf"));
    assert!(
        !fake
            .asked
            .iter()
            .any(|url| url.contains("thumbnail") || url.contains("preview"))
    );
    assert!(matches!(
        status_of(&state, "f2"),
        FileStatus::NotFetched { .. }
    ));
    assert!(!state.files.contains_key("f3"));
    let counts = state.file_counts();
    assert_eq!((counts.known, counts.fetched, counts.failed), (2, 1, 1));
}

#[test]
fn files_spend_only_what_the_conversations_leave_of_the_allowance() {
    let ids: Vec<String> = (0..10).map(|n| format!("file-{n}")).collect();
    let mut fake = Fake::default();
    let listed: Vec<_> = ids.iter().map(|id| (id.as_str(), 3)).collect();
    chatgpt_with(&mut fake, &listed);
    for id in &ids {
        chatgpt_file(&mut fake, id, b"x");
    }
    let mut state = connected();

    state.preferred_file = Some("file-9".into());
    // Twelve credits: one conversation, then five files at two requests each.
    let (outcome, kept) = pass(&mut fake, &mut state, &FakeClock::at(5), Limits::default());

    assert_eq!(outcome.fetched, 1);
    assert_eq!(kept.files.len(), 5);
    assert_eq!(status_of(&state, "file-9"), FileStatus::Fetched);
    assert_eq!(status_of(&state, "file-4"), FileStatus::Pending);
    assert!(state.preferred_file.is_none());
    assert_eq!(state.fetched_today, 11);
    assert_eq!(outcome.requests, 2 + 1 + 10);
    assert_eq!(state.file_counts().fetched, 5);
    let pending = state
        .files
        .values()
        .filter(|entry| entry.status == FileStatus::Pending)
        .count();
    assert_eq!(pending, 5);
}

#[test]
fn the_daily_limit_counts_file_requests_and_conversations_come_first() {
    let mut fake = Fake::default();
    chatgpt_with(&mut fake, &[("file-1", 3)]);
    chatgpt_file(&mut fake, "file-1", b"x");
    let limits = Limits {
        daily_cap: 3,
        ..Limits::default()
    };
    let mut state = connected();

    let (_, kept) = pass(&mut fake, &mut state, &FakeClock::at(5), limits);
    assert_eq!(kept.files.len(), 1);
    assert_eq!(state.fetched_today, 3);
    assert_eq!(state.health, Health::Capped);

    // A backlog of conversations larger than the allowance leaves files none.
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("c3", "3"), ("c2", "2"), ("c1", "1")], 3);
    for id in ["c1", "c2", "c3"] {
        chatgpt_conversation(&mut fake, id);
    }
    let mut state = connected();
    state.files.insert(
        "file-9".to_owned(),
        crate::account_sync::files::FileEntry {
            file: crate::account_sync::files::FileRef {
                id: "file-9".to_owned(),
                conversation: "c0".to_owned(),
                name: None,
                media_type: None,
                size: None,
                path: None,
            },
            status: FileStatus::Pending,
        },
    );
    let (outcome, _) = pass(&mut fake, &mut state, &FakeClock::at(5), limits);
    assert_eq!(outcome.fetched, 3);
    assert!(!fake.asked.iter().any(|url| url.contains("/files/")));
    assert_eq!(status_of(&state, "file-9"), FileStatus::Pending);
}

#[test]
fn conversations_stored_before_files_were_fetched_have_theirs_listed_once() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("old", "1")], 1);
    let signed = format!("{SIGNED}/file-o?sig=s");
    fake.json(
        &format!("{API}/files/download/file-o?conversation_id=old&inline=false"),
        &json!({"download_url": signed}),
    );
    fake.file(&signed, b"old file", "image/jpeg");
    let mut state = connected();
    state.backfilled = true;
    state.known.insert("old".into(), "1".into());
    let mut kept = Kept::default();
    kept.on_disk.insert(
        "old".into(),
        json!({"mapping": {"n": {"message": {"metadata": {"attachments": [
            {"id": "file-o", "name": "photo.jpg", "mime_type": "image/jpeg"}
        ]}}}}})
        .to_string()
        .into_bytes(),
    );

    let outcome = run(
        &Chatgpt,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(3),
    );

    assert_eq!(outcome.fetched, 0);
    assert_eq!(outcome.files, 1);
    assert_eq!(kept.files[0].2, b"old file");
    assert!(state.files_indexed);
}

#[test]
fn newer_file_rules_list_stored_conversations_again_and_fetch_what_had_no_copy() {
    let mut fake = Fake::default();
    signed_in(&mut fake);
    chatgpt_list(&mut fake, 0, &[("old", "1")], 1);
    let signed = format!("{SIGNED}/file-o?sig=s");
    fake.json(
        &format!("{API}/files/download/file-o?conversation_id=old&inline=false"),
        &json!({"download_url": signed}),
    );
    fake.file(&signed, b"old file", "image/jpeg");
    let mut state = connected();
    state.backfilled = true;
    state.known.insert("old".into(), "1".into());
    // Listed by an older build, which found no copy to download.
    state.files_indexed = true;
    state.files.insert(
        "file-o".into(),
        FileEntry {
            file: FileRef {
                id: "file-o".into(),
                conversation: "old".into(),
                name: None,
                media_type: None,
                size: None,
                path: None,
            },
            status: FileStatus::NotFetched {
                reason: "the service names no copy to download".into(),
            },
        },
    );
    let mut kept = Kept::default();
    kept.on_disk.insert(
        "old".into(),
        json!({"mapping": {"n": {"message": {"metadata": {"attachments": [
            {"id": "file-o", "name": "photo.jpg", "mime_type": "image/jpeg"}
        ]}}}}})
        .to_string()
        .into_bytes(),
    );

    let outcome = run(
        &Chatgpt,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(3),
    );

    assert_eq!(outcome.files, 1);
    assert_eq!(status_of(&state, "file-o"), FileStatus::Fetched);
    assert!(state.files_rules >= 1);
}
