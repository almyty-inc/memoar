//! A pause in Memoar Desktop and a paused or disconnected chat account hold
//! back uploads on every path the CLI sends from.

use memoar_daemon::{Hold, OfflineQueue};
use std::fs;

use super::mock::{configured_paths, spawn_mock_api};
use crate::args::SyncArgs;
use crate::config::RuntimePaths;
use crate::hold::upload_hold;
use crate::sync::sync;

fn account_state(paths: &RuntimePaths, id: &str, state: &str) {
    let dir = paths.data_dir.join("account-sync").join(id);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("state.json"), state).unwrap();
}

fn queue_chat(paths: &RuntimePaths, queue: &OfflineQueue) {
    let dir = paths.data_dir.join("account-sync/claude");
    fs::create_dir_all(dir.join("conversations")).unwrap();
    fs::create_dir_all(dir.join("files")).unwrap();
    let chat = dir.join("conversations/c1.json");
    let file = dir.join("files/f1");
    fs::write(&chat, b"{\"uuid\":\"c1\"}").unwrap();
    fs::write(&file, b"\x89PNG attachment").unwrap();
    queue.enqueue("claude-web", &chat).unwrap();
    let meta = memoar_daemon::FileMeta {
        content_type: Some("image/png".to_owned()),
        file_name: Some("plot.png".to_owned()),
    };
    queue
        .enqueue_file(
            "claude-web-file",
            &file,
            &meta,
            memoar_daemon::RedactionConfig::disabled(),
        )
        .unwrap();
}

fn untouched(queue: &OfflineQueue, expected: usize) {
    let waiting = queue.pending(10).unwrap();
    assert_eq!(waiting.len(), expected);
    assert!(waiting.iter().all(|row| row.attempts == 0), "{waiting:?}");
    assert_eq!(queue.counts().unwrap().synced, 0);
}

fn sent(requests: &[super::mock::RecordedRequest]) -> Vec<String> {
    requests
        .iter()
        .map(|request| request.path.clone())
        .filter(|path| path.starts_with("/v1/ingest/"))
        .collect()
}

#[test]
fn upload_hold_reads_the_desktop_pause_and_each_chat_accounts_state() {
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, "http://127.0.0.1:9/v1");
    let held = |id: &str| {
        let hold = upload_hold(&paths).unwrap();
        (
            hold.blocks(&format!("{id}-web")),
            hold.blocks(&format!("{id}-web-file")),
        )
    };
    // Never connected in the app: nothing to hold.
    assert_eq!(held("chatgpt"), (false, false));
    assert!(!upload_hold(&paths).unwrap().blocks("claude-code"));
    account_state(&paths, "chatgpt", r#"{"connected":true}"#);
    assert_eq!(held("chatgpt"), (false, false));
    account_state(&paths, "chatgpt", r#"{"connected":true,"paused":true}"#);
    assert_eq!(held("chatgpt"), (true, true));
    // What disconnecting writes.
    account_state(&paths, "chatgpt", r#"{"connected":false,"paused":false}"#);
    assert_eq!(held("chatgpt"), (true, true));
    account_state(&paths, "chatgpt", "not json");
    assert_eq!(held("chatgpt"), (true, true));
    assert_eq!(held("claude"), (false, false));

    let desktop = crate::desktop_lease(&paths).unwrap();
    desktop.set_paused(&paths, true);
    assert_eq!(upload_hold(&paths).unwrap(), Hold::everything());
    desktop.set_paused(&paths, false);
    assert!(!upload_hold(&paths).unwrap().all);
}

#[test]
fn manual_sync_while_the_desktop_is_paused_sends_nothing_and_says_so() {
    // No request is answered: any request the sync made would fail it.
    let (endpoint, requests, server) = spawn_mock_api(0, None);
    server.join().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, &endpoint);
    let session = paths.home.join(".claude/projects/-fixture/session.jsonl");
    fs::create_dir_all(session.parent().unwrap()).unwrap();
    fs::write(&session, b"{\"type\":\"user\"}\n").unwrap();
    let queue = OfflineQueue::open(&paths.queue_file()).unwrap();
    queue_chat(&paths, &queue);
    let desktop = crate::desktop_lease(&paths).unwrap();
    desktop.set_paused(&paths, true);

    let error = sync(&SyncArgs::default(), true, &paths).unwrap_err();

    assert_eq!(error.code, "MEMOAR_PAUSED");
    assert!(error.message.contains("paused"), "{}", error.message);
    assert!(error.hint.contains("Resume"), "{}", error.hint);
    assert!(requests.lock().unwrap().is_empty());
    untouched(&queue, 2);
}

#[test]
fn a_paused_or_disconnected_chat_account_holds_its_chats_and_attachments_during_sync() {
    for state in [
        r#"{"connected":true,"paused":true}"#,
        r#"{"connected":false}"#,
    ] {
        let temp = tempfile::tempdir().unwrap();
        let (endpoint, requests, _server) = spawn_mock_api(40, None);
        let paths = configured_paths(&temp, &endpoint);
        fs::create_dir_all(&paths.home).unwrap();
        let queue = OfflineQueue::open(&paths.queue_file()).unwrap();
        queue_chat(&paths, &queue);
        account_state(&paths, "claude", state);

        sync(&SyncArgs::default(), true, &paths).unwrap();

        assert!(sent(&requests.lock().unwrap()).iter().all(|path| {
            !path.starts_with("/v1/ingest/artifacts") && path != "/v1/ingest/manifests"
        }));
        untouched(&queue, 2);
        assert_eq!(queue.counts().unwrap().retry, 0);
        if state.contains("\"connected\":false") {
            // Desktop discards these rows on disconnect and again before a
            // new sign-in, so they are never released to another account.
            continue;
        }
        // Resumed: the same rows go, once each.
        account_state(&paths, "claude", r#"{"connected":true}"#);
        let (endpoint, requests, _server) = spawn_mock_api(40, None);
        let paths = configured_paths(&temp, &endpoint);
        let report = sync(&SyncArgs::default(), true, &paths).unwrap();
        assert_eq!(report.data["sync"]["uploaded"], 2);
        assert!(sent(&requests.lock().unwrap()).contains(&"/v1/ingest/manifests".to_owned()));
        assert!(queue.pending(10).unwrap().is_empty());
    }
}
