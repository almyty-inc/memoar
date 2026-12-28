//! A pass against a fake Perplexity, Grok and Le Chat: the endpoints each
//! adapter asks, in order, and what it keeps. Uses the fakes in
//! `engine_tests.rs`.

use serde_json::{Value, json};

use super::*;
use crate::account_sync::grok::Grok;
use crate::account_sync::lechat::Lechat;
use crate::account_sync::perplexity::Perplexity;
use crate::account_sync::service::{Method, Service, Summary, SyncError, encode};

fn one_pass(service: &dyn Service, fake: &mut Fake, state: &mut SyncState) -> (Outcome, Kept) {
    let mut kept = Kept::default();
    let outcome = run(
        service,
        fake,
        state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(3),
    );
    (outcome, kept)
}

const PPLX: &str = "https://www.perplexity.ai";
const PPLX_THREAD: &str = "with_schematized_response=true&version=2.18&source=default&limit=100&offset=0&from_first=true&supported_block_use_cases=answer_modes&supported_block_use_cases=preserve_latex";

#[test]
fn perplexity_lists_threads_and_keeps_each_as_sent() {
    let mut fake = Fake::default();
    fake.json(
        &format!("{PPLX}/api/auth/session?version=2.18&source=default"),
        &json!({"user": {"id": "u1"}}),
    );
    fake.json(
        &format!("{PPLX}/rest/thread/list_ask_threads?version=2.18&source=default"),
        &json!([{"uuid": "t1", "slug": "s", "title": "x", "last_query_datetime": "2026-12-04T10:00:00", "has_next_page": false}]),
    );
    let thread = r#"{"entries":[{"uuid":"e1","query_str":"q"}],"has_next_page":false}"#;
    fake.status(&format!("{PPLX}/rest/thread/t1?{PPLX_THREAD}"), 200, thread);
    let mut state = connected();

    let (outcome, kept) = one_pass(&Perplexity, &mut fake, &mut state);

    assert_eq!(outcome.fetched, 1);
    assert_eq!(kept.stored, [("t1".to_owned(), thread.as_bytes().to_vec())]);
    assert_eq!(state.known["t1"], "2026-12-04T10:00:00");
    assert!(
        fake.sent
            .iter()
            .all(|request| request.headers.is_some() || request.url.contains("/api/auth/"))
    );
}

#[test]
fn perplexity_joins_every_entry_page_of_a_long_thread_once() {
    let mut fake = Fake::default();
    let first = json!({"entries": [{"uuid": "e1"}], "has_next_page": true, "next_cursor": "k"});
    let second = json!({"entries": [{"uuid": "e1"}, {"uuid": "e2"}], "has_next_page": false});
    fake.json(&format!("{PPLX}/rest/thread/t1?{PPLX_THREAD}"), &first);
    fake.json(
        &format!("{PPLX}/rest/thread/t1?{PPLX_THREAD}&cursor=k"),
        &second,
    );
    let summary = Summary {
        created: None,
        id: "t1".into(),
        updated: "1".into(),
        title: None,
    };

    let bytes = Perplexity
        .fetch(&mut fake, &Default::default(), &summary)
        .unwrap();

    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["entries"], json!([{"uuid": "e1"}, {"uuid": "e2"}]));
    assert_eq!(body["has_next_page"], false);
}

#[test]
fn perplexity_reads_an_empty_session_as_signed_out() {
    let mut fake = Fake::default();
    fake.json(
        &format!("{PPLX}/api/auth/session?version=2.18&source=default"),
        &json!({}),
    );
    assert_eq!(Perplexity.account(&mut fake), Err(SyncError::SignedOut));
}

const GROK: &str = "https://grok.com/rest/app-chat/conversations";

fn grok_signed_in(fake: &mut Fake) {
    fake.json(
        "https://grok.com/api/auth/session",
        &json!({"status": "authenticated", "session": {"userId": "u"}}),
    );
}

#[test]
fn grok_reads_the_response_tree_then_the_responses_and_downloads_a_file() {
    let mut fake = Fake::default();
    grok_signed_in(&mut fake);
    fake.json(
        &format!("{GROK}?pageSize=60"),
        &json!({"conversations": [{"conversationId": "g1", "title": "x", "createTime": "2026-12-01T00:00:00Z", "modifyTime": "2026-12-02T00:00:00Z"}], "nextPageToken": ""}),
    );
    fake.json(
        &format!("{GROK}/g1/response-node?includeThreads=true"),
        &json!({"responseNodes": [{"responseId": "r1", "sender": "human"}, {"responseId": "r2", "sender": "assistant", "parentResponseId": "r1"}]}),
    );
    let file = json!({"fileMetadataId": "f1", "fileName": "a.txt", "fileMimeType": "text/plain", "fileUri": "users/u/f1/a.txt"});
    fake.json(
        &format!("{GROK}/g1/load-responses"),
        &json!({"responses": [
            {"responseId": "r1", "sender": "human", "message": "hi", "fileAttachmentsMetadata": [file]},
            {"responseId": "r2", "sender": "assistant", "message": "hello", "parentResponseId": "r1"}
        ]}),
    );
    fake.json(
        &format!("{GROK}/g1"),
        &json!({"conversationId": "g1", "title": "x"}),
    );
    fake.file(
        "https://assets.grok.com/users/u/f1/a.txt",
        b"text",
        "text/plain",
    );
    let mut state = connected();

    let (outcome, kept) = one_pass(&Grok, &mut fake, &mut state);

    assert_eq!(outcome.fetched, 1);
    assert_eq!(outcome.files, 1);
    let stored: Value = serde_json::from_slice(&kept.stored[0].1).unwrap();
    assert_eq!(stored["conversation"]["title"], "x");
    assert_eq!(stored["responses"].as_array().unwrap().len(), 2);
    assert_eq!(stored["responseNodes"][1]["parentResponseId"], "r1");
    let post = fake
        .sent
        .iter()
        .find(|request| request.url.ends_with("/load-responses"))
        .unwrap();
    assert!(
        matches!(&post.method, Method::Post { body, .. } if body == r#"{"responseIds":["r1","r2"]}"#)
    );
    assert_eq!(kept.files[0].0, "grok-web-file");
    assert_eq!(kept.files[0].2, b"text");
}

#[test]
fn grok_reads_a_visitor_without_a_user_as_signed_out() {
    let mut fake = Fake::default();
    fake.json(
        "https://grok.com/api/auth/session",
        &json!({"status": "unauthenticated"}),
    );
    assert_eq!(Grok.account(&mut fake), Err(SyncError::SignedOut));
    fake.status("https://grok.com/api/auth/session", 403, "");
    assert_eq!(Grok.account(&mut fake), Err(SyncError::SignedOut));
}

fn trpc(procs: &str, input: &Value) -> String {
    format!(
        "https://chat.mistral.ai/api/trpc/{procs}?batch=1&input={}",
        encode(&input.to_string())
    )
}

fn ok(payload: Value) -> Value {
    json!({"result": {"data": {"json": payload}}})
}

#[test]
fn lechat_reads_the_chat_and_its_messages_in_one_batch() {
    let mut fake = Fake::default();
    fake.json(
        &trpc("user.session", &json!({"0": {"json": {}}})),
        &json!([ok(json!({"user": {"id": "u"}}))]),
    );
    fake.json(
        &trpc("chat.last", &json!({"0": {"json": {}}})),
        &json!([ok(json!({"items": [{"id": "m1", "title": "x", "updatedAt": "2026-12-03T00:00:00.000Z"}], "nextCursor": null}))]),
    );
    let chat = json!([
        ok(json!({"id": "m1", "title": "x"})),
        ok(json!({"items": [{"id": "a", "role": "user", "content": "hi"}], "nextCursor": null}))
    ]);
    let batch = trpc(
        "chat.byId,message.all",
        &json!({"0": {"json": {"id": "m1"}}, "1": {"json": {"chatId": "m1"}}}),
    );
    fake.json(&batch, &chat);
    let mut state = connected();

    let (outcome, kept) = one_pass(&Lechat, &mut fake, &mut state);

    assert_eq!(outcome.fetched, 1);
    assert_eq!(kept.stored[0].1, chat.to_string().into_bytes());
    assert_eq!(state.known["m1"], "2026-12-03T00:00:00.000Z");
}

#[test]
fn lechat_appends_each_further_message_page_to_the_batch() {
    let mut fake = Fake::default();
    let batch = trpc(
        "chat.byId,message.all",
        &json!({"0": {"json": {"id": "m1"}}, "1": {"json": {"chatId": "m1"}}}),
    );
    fake.json(
        &batch,
        &json!([
            ok(json!({"id": "m1"})),
            ok(json!({"items": [{"id": "a"}], "nextCursor": "c2"}))
        ]),
    );
    let more = trpc(
        "message.all",
        &json!({"0": {"json": {"chatId": "m1", "cursor": "c2"}}}),
    );
    fake.json(
        &more,
        &json!([ok(json!({"items": [{"id": "b"}], "nextCursor": null}))]),
    );
    let summary = Summary {
        created: None,
        id: "m1".into(),
        updated: "1".into(),
        title: None,
    };

    let bytes = Lechat
        .fetch(&mut fake, &Default::default(), &summary)
        .unwrap();

    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body.as_array().unwrap().len(), 3);
    assert_eq!(body[2]["result"]["data"]["json"]["items"][0]["id"], "b");
}

#[test]
fn lechat_reads_an_anonymous_session_as_signed_out() {
    let mut fake = Fake::default();
    fake.json(
        &trpc("user.session", &json!({"0": {"json": {}}})),
        &json!([ok(json!({"user": null}))]),
    );
    assert_eq!(Lechat.account(&mut fake), Err(SyncError::SignedOut));
}
