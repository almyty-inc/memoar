//! A hold is re-read before every request a drain makes: a pause stops the
//! drain at the next request boundary, and a held source keeps its rows queued
//! without an attempt charged or a manifest declaring them.

use chrono::Utc;
use std::collections::HashSet;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use crate::capabilities::IngestCapabilities;
use crate::error::DaemonError;
use crate::hold::Hold;
use crate::manifest::{IngestManifest, IngestReceipt, SyncTransport};
use crate::queue::{OfflineQueue, QueuedArtifact};
use crate::sync::SyncEngine;

/// Counts every request and can pause the drain while an upload is on the wire.
#[derive(Default)]
struct Recorder {
    requests: AtomicUsize,
    uploads: AtomicUsize,
    manifests: Mutex<Vec<IngestManifest>>,
    /// Set while the first upload body is being sent.
    pause_during_upload: Option<Arc<AtomicBool>>,
}

impl SyncTransport for Recorder {
    fn missing(&self, _machine: &str, hashes: &[String]) -> Result<HashSet<String>, DaemonError> {
        self.requests.fetch_add(1, Ordering::SeqCst);
        Ok(hashes.iter().cloned().collect())
    }

    fn upload(&self, _artifact: &QueuedArtifact, _bytes: Vec<u8>) -> Result<(), DaemonError> {
        self.requests.fetch_add(1, Ordering::SeqCst);
        self.uploads.fetch_add(1, Ordering::SeqCst);
        if let Some(paused) = &self.pause_during_upload {
            paused.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    fn submit_manifest(&self, manifest: &IngestManifest) -> Result<IngestReceipt, DaemonError> {
        self.requests.fetch_add(1, Ordering::SeqCst);
        self.manifests.lock().unwrap().push(manifest.clone());
        Ok(IngestReceipt {
            batch_id: manifest.batch_id.clone(),
            accepted: manifest.artifacts.len() as u64,
            duplicate: 0,
            queued_at: Utc::now().to_rfc3339(),
        })
    }

    fn ingest_capabilities(&self) -> IngestCapabilities {
        self.requests.fetch_add(1, Ordering::SeqCst);
        IngestCapabilities::default()
    }
}

fn queue_of(temp: &tempfile::TempDir, rows: &[(&str, &str)]) -> OfflineQueue {
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    for (index, (source, text)) in rows.iter().enumerate() {
        let path = temp.path().join(format!("item-{index}"));
        fs::write(&path, text).unwrap();
        queue.enqueue(source, &path).unwrap();
    }
    queue
}

fn untouched(queue: &OfflineQueue, expected: usize) {
    let waiting = queue.pending(100).unwrap();
    assert_eq!(waiting.len(), expected);
    assert!(waiting.iter().all(|row| row.attempts == 0), "{waiting:?}");
    assert_eq!(queue.counts().unwrap().retry, 0);
    assert_eq!(queue.counts().unwrap().synced, 0);
}

#[test]
fn a_desktop_pause_stops_the_drain_before_any_request() {
    let temp = tempfile::tempdir().unwrap();
    let queue = queue_of(&temp, &[("fixture", "a"), ("claude-web", "b")]);
    let engine = SyncEngine::new(Recorder::default()).with_source_filter(|| Ok(Hold::everything()));

    let report = engine.drain(&queue, "machine").unwrap();

    assert_eq!(report.uploaded, 0);
    assert_eq!(engine.transport().requests.load(Ordering::SeqCst), 0);
    untouched(&queue, 2);
    assert_eq!(engine.sync(&queue, "machine").unwrap().uploaded, 0);
    assert_eq!(engine.transport().requests.load(Ordering::SeqCst), 0);
}

#[test]
fn pausing_during_an_upload_finishes_that_body_and_sends_nothing_after() {
    let temp = tempfile::tempdir().unwrap();
    let queue = queue_of(
        &temp,
        &[("fixture", "a"), ("fixture", "b"), ("fixture", "c")],
    );
    let paused = Arc::new(AtomicBool::new(false));
    let flag = paused.clone();
    let engine = SyncEngine::new(Recorder {
        pause_during_upload: Some(paused.clone()),
        ..Recorder::default()
    })
    .with_source_filter(move || {
        Ok(if flag.load(Ordering::SeqCst) {
            Hold::everything()
        } else {
            Hold::default()
        })
    });

    let report = engine.drain(&queue, "machine").unwrap();

    // The body already on the wire completes. Nothing follows it, not even
    // the manifest, so nothing is acknowledged.
    assert_eq!(engine.transport().uploads.load(Ordering::SeqCst), 1);
    assert!(engine.transport().manifests.lock().unwrap().is_empty());
    assert_eq!(report.failed, 0);
    untouched(&queue, 3);

    let resumed = SyncEngine::new(Recorder::default());
    assert_eq!(resumed.drain(&queue, "machine").unwrap().uploaded, 3);
    assert!(queue.pending(10).unwrap().is_empty());
}

#[test]
fn a_held_chat_account_keeps_its_chats_and_attachments_queued_without_penalty() {
    let temp = tempfile::tempdir().unwrap();
    let rows = [
        ("fixture", "session"),
        ("chatgpt-web", "chat"),
        ("chatgpt-web-file", "attachment"),
    ];
    let queue = queue_of(&temp, &rows);
    let held = Hold::sources(["chatgpt-web", "chatgpt-web-file"]);
    let engine = SyncEngine::new(Recorder::default()).with_source_filter(move || Ok(held.clone()));

    assert_eq!(engine.drain(&queue, "machine").unwrap().uploaded, 1);

    let declared: Vec<String> = engine
        .transport()
        .manifests
        .lock()
        .unwrap()
        .iter()
        .flat_map(|m| m.artifacts.iter().map(|a| a.source.clone()))
        .collect();
    assert_eq!(declared, ["fixture"]);
    let waiting = queue.pending(10).unwrap();
    let mut sources: Vec<_> = waiting.iter().map(|row| row.source.as_str()).collect();
    sources.sort_unstable();
    assert_eq!(sources, ["chatgpt-web", "chatgpt-web-file"]);
    assert!(waiting.iter().all(|row| row.attempts == 0));
    assert_eq!(queue.counts().unwrap().retry, 0);
    assert!(queue.uploaded_paths("chatgpt-web").unwrap().is_empty());

    let released = SyncEngine::new(Recorder::default());
    assert_eq!(released.drain(&queue, "machine").unwrap().uploaded, 2);
    assert!(queue.pending(10).unwrap().is_empty());
}

#[test]
fn discarding_an_accounts_unsent_rows_leaves_other_sources_and_acknowledged_rows() {
    let temp = tempfile::tempdir().unwrap();
    let queue = queue_of(
        &temp,
        &[
            ("chatgpt-web", "sent"),
            ("chatgpt-web", "waiting"),
            ("chatgpt-web-file", "attachment"),
            ("claude-web", "other account"),
        ],
    );
    let sent = queue
        .pending(10)
        .unwrap()
        .into_iter()
        .find(|row| row.source_path.ends_with("item-0"))
        .unwrap();
    queue.mark_synced(&sent.sha256, &sent.source_path).unwrap();

    let removed = queue
        .discard_unsent(&["chatgpt-web", "chatgpt-web-file"])
        .unwrap();

    assert_eq!(removed, 2);
    let waiting = queue.pending(10).unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].source, "claude-web");
    assert_eq!(queue.uploaded_paths("chatgpt-web").unwrap().len(), 1);
}
