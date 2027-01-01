//! Disconnecting a chat account discards what it queued and did not send, so
//! none of it can reach a later connection, another account or another
//! archive. Pausing keeps the rows as they are: the CLI's upload hold holds
//! them back until the account resumes.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use memoar_daemon::{FileMeta, OfflineQueue, RedactionConfig};

use super::AccountSync;
use crate::account_sync::service::{Request, Response, TransportError};
use crate::account_sync::state::SyncState;
use crate::account_sync::web::{Site, WebHost};
use crate::paths::Paths;

fn scratch(temp: &tempfile::TempDir) -> Paths {
    Paths {
        config_dir: temp.path().join("config"),
        data_dir: temp.path().join("data"),
        home: temp.path().join("home"),
    }
}

/// One chat and one attachment of ChatGPT waiting, one chat of ChatGPT
/// already acknowledged, and one claude.ai chat waiting.
fn queue_rows(paths: &Paths) -> OfflineQueue {
    let root = paths.data_dir.join("account-sync");
    for dir in [
        "chatgpt/conversations",
        "chatgpt/files",
        "claude/conversations",
    ] {
        std::fs::create_dir_all(root.join(dir)).unwrap();
    }
    let queue = OfflineQueue::open(&paths.data_dir.join("queue.sqlite3")).unwrap();
    let write = |relative: &str, text: &str| {
        let path = root.join(relative);
        std::fs::write(&path, text).unwrap();
        path
    };
    let sent = write("chatgpt/conversations/sent.json", "{\"sent\":1}");
    queue.enqueue("chatgpt-web", &sent).unwrap();
    let acknowledged = queue.pending(10).unwrap().remove(0);
    queue
        .mark_synced(&acknowledged.sha256, &acknowledged.source_path)
        .unwrap();
    queue
        .enqueue("chatgpt-web", &write("chatgpt/conversations/c1.json", "{}"))
        .unwrap();
    let meta = FileMeta {
        content_type: Some("image/png".to_owned()),
        file_name: Some("plot.png".to_owned()),
    };
    queue
        .enqueue_file(
            "chatgpt-web-file",
            &write("chatgpt/files/f1", "png"),
            &meta,
            RedactionConfig::disabled(),
        )
        .unwrap();
    queue
        .enqueue("claude-web", &write("claude/conversations/c2.json", "{}"))
        .unwrap();
    queue
}

fn waiting_sources(queue: &OfflineQueue) -> Vec<String> {
    let mut sources: Vec<_> = queue
        .pending(10)
        .unwrap()
        .into_iter()
        .map(|row| row.source)
        .collect();
    sources.sort();
    sources
}

#[test]
fn pausing_keeps_the_accounts_queued_chats_and_attachments_as_they_are() {
    let temp = tempfile::tempdir().unwrap();
    let paths = scratch(&temp);
    let queue = queue_rows(&paths);
    let sync = AccountSync::new(&paths, None);
    let mut state = sync.state("chatgpt");
    state.connected = true;
    sync.save("chatgpt", &state).unwrap();

    assert!(sync.set_paused("chatgpt", true).unwrap().paused);
    assert_eq!(
        waiting_sources(&queue),
        ["chatgpt-web", "chatgpt-web-file", "claude-web"]
    );
    assert!(!sync.set_paused("chatgpt", false).unwrap().paused);
    assert_eq!(waiting_sources(&queue).len(), 3);
}

#[test]
fn disconnect_discards_the_accounts_unsent_chats_and_attachments() {
    let temp = tempfile::tempdir().unwrap();
    let paths = scratch(&temp);
    let queue = queue_rows(&paths);
    let sync = AccountSync::new(&paths, None);
    let mut state = sync.state("chatgpt");
    state.connected = true;
    sync.save("chatgpt", &state).unwrap();

    assert_eq!(sync.disconnect("chatgpt").unwrap(), SyncState::default());

    assert_eq!(waiting_sources(&queue), ["claude-web"]);
    assert_eq!(queue.uploaded_paths("chatgpt-web").unwrap().len(), 1);
    assert_eq!(queue.counts().unwrap().retry, 0);
}

/// Signs in at once and answers ChatGPT's account check.
#[derive(Default)]
struct SignedIn {
    open: AtomicBool,
}

impl WebHost for SignedIn {
    fn open_sign_in(&self, _: &Site) {
        self.open.store(true, Ordering::SeqCst);
    }
    fn sign_in_open(&self, _: &Site) -> bool {
        self.open.load(Ordering::SeqCst)
    }
    fn close_sign_in(&self, _: &Site) {
        self.open.store(false, Ordering::SeqCst);
    }
    fn send(&self, _: &Site, _: &Request) -> Result<Response, TransportError> {
        Ok(Response {
            status: 200,
            body: r#"{"items":[]}"#.to_owned(),
            retry_after: None,
            content_type: None,
        })
    }
    fn release(&self, _: &Site) {}
    fn forget(&self, _: &Site) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn a_new_connection_never_inherits_rows_left_by_the_last_one() {
    let temp = tempfile::tempdir().unwrap();
    let paths = scratch(&temp);
    // Rows a disconnected account left behind, as an older build kept them.
    let queue = queue_rows(&paths);
    let sync = AccountSync::new(&paths, Some(Arc::new(SignedIn::default())));
    sync.save("chatgpt", &SyncState::default()).unwrap();

    assert!(sync.connect("chatgpt").unwrap().connected);

    assert_eq!(waiting_sources(&queue), ["claude-web"]);
    // Signing in again to the connection that is already there keeps its rows.
    let fresh = paths
        .data_dir
        .join("account-sync/chatgpt/conversations/c3.json");
    std::fs::write(&fresh, "{\"fresh\":1}").unwrap();
    queue.enqueue("chatgpt-web", &fresh).unwrap();
    assert!(sync.connect("chatgpt").unwrap().connected);
    assert_eq!(waiting_sources(&queue), ["chatgpt-web", "claude-web"]);
}
