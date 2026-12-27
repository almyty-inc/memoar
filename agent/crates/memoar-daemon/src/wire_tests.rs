use std::collections::HashSet;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;

use super::*;
use crate::manifest::{IngestManifest, IngestReceipt};
use crate::redaction::RedactionConfig;

/// Records every body, and answers an append with `append_status`.
struct Recorder {
    capabilities: IngestCapabilities,
    append_status: Option<u16>,
    bodies: Mutex<Vec<UploadBody>>,
}

impl Recorder {
    fn new(capabilities: IngestCapabilities, append_status: Option<u16>) -> Self {
        Self {
            capabilities,
            append_status,
            bodies: Mutex::new(Vec::new()),
        }
    }
}

impl SyncTransport for Recorder {
    fn missing(&self, _: &str, hashes: &[String]) -> Result<HashSet<String>, DaemonError> {
        Ok(hashes.iter().cloned().collect())
    }

    fn upload(&self, _: &QueuedArtifact, bytes: Vec<u8>) -> Result<(), DaemonError> {
        self.upload_body(&artifact(), UploadBody::plain(bytes))
    }

    fn submit_manifest(&self, _: &IngestManifest) -> Result<IngestReceipt, DaemonError> {
        unreachable!("not part of these tests")
    }

    fn ingest_capabilities(&self) -> IngestCapabilities {
        self.capabilities
    }

    fn upload_body(&self, _: &QueuedArtifact, body: UploadBody) -> Result<(), DaemonError> {
        let append = body.base.is_some();
        self.bodies.lock().unwrap().push(body);
        match self.append_status.filter(|_| append) {
            Some(status) => Err(DaemonError::Http {
                status,
                body: r#"{"code":"base_mismatch"}"#.to_owned(),
            }),
            None => Ok(()),
        }
    }
}

fn artifact() -> QueuedArtifact {
    QueuedArtifact {
        sha256: "0".repeat(64),
        size: 0,
        source: "claude-code".to_owned(),
        source_path: "/work/session.jsonl".to_owned(),
        local_path: None,
        modified_at: "2026-12-27T00:00:00Z".to_owned(),
        status: crate::queue::QueueStatus::Pending,
        attempts: 0,
        last_error: None,
        redacted: false,
        redaction_count: 0,
        path_masks: RedactionConfig::disabled(),
        content_type: None,
        file_name: None,
    }
}

fn decompress(bytes: &[u8]) -> Vec<u8> {
    let mut plain = Vec::new();
    ruzstd::decoding::StreamingDecoder::new(bytes)
        .unwrap()
        .read_to_end(&mut plain)
        .unwrap();
    plain
}

const ALL: IngestCapabilities = IngestCapabilities {
    zstd: true,
    append: true,
    attachments: false,
    max_artifact_bytes: 256 * 1024 * 1024,
};

fn base_of(bytes: &[u8]) -> AppendBase {
    AppendBase {
        sha256: sha256_bytes(bytes),
        offset: bytes.len() as u64,
    }
}

#[test]
fn a_compressed_body_decodes_to_the_content_it_was_made_from() {
    let content = "{\"type\":\"user\",\"text\":\"hello\"}\n".repeat(2000);
    let compressed = compress(content.as_bytes());
    assert!(
        compressed.len() < content.len() / 10,
        "{}",
        compressed.len()
    );
    assert_eq!(decompress(&compressed), content.as_bytes());
    assert_eq!(decompress(&compress(b"")), b"");
}

#[test]
fn zstd_sends_the_whole_file_compressed_under_its_plain_hash() {
    let content = b"line one\nline two\n".repeat(100);
    let zstd_only = IngestCapabilities {
        append: false,
        ..ALL
    };
    let recorder = Recorder::new(zstd_only, None);
    send_artifact(&recorder, &artifact(), content.clone(), None, &zstd_only).unwrap();
    let bodies = recorder.bodies.lock().unwrap();
    assert_eq!(bodies.len(), 1);
    assert!(bodies[0].zstd && bodies[0].base.is_none());
    assert_eq!(decompress(&bodies[0].bytes), content);
}

#[test]
fn an_old_archive_gets_the_whole_file_as_it_always_did() {
    let old = b"first\n".to_vec();
    let mut content = old.clone();
    content.extend_from_slice(b"second\n");
    let recorder = Recorder::new(IngestCapabilities::default(), None);
    let base = base_of(&old);
    send_artifact(
        &recorder,
        &artifact(),
        content.clone(),
        Some(&base),
        &IngestCapabilities::default(),
    )
    .unwrap();
    assert_eq!(
        *recorder.bodies.lock().unwrap(),
        vec![UploadBody::plain(content)]
    );
}

#[test]
fn a_file_that_grew_sends_only_what_was_appended() {
    let old = b"first\n".repeat(50);
    let mut content = old.clone();
    content.extend_from_slice(b"second\n");
    let recorder = Recorder::new(ALL, None);
    let base = base_of(&old);
    send_artifact(&recorder, &artifact(), content, Some(&base), &ALL).unwrap();
    let bodies = recorder.bodies.lock().unwrap();
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0].base.as_ref(), Some(&base));
    assert!(bodies[0].zstd);
    assert_eq!(decompress(&bodies[0].bytes), b"second\n");
}

#[test]
fn a_file_whose_start_changed_goes_up_whole() {
    let old = b"first\n".to_vec();
    let content = b"FIRST\nsecond\n".to_vec();
    let base = base_of(&old);
    assert!(!extends(&content, &base));
    let recorder = Recorder::new(ALL, None);
    send_artifact(&recorder, &artifact(), content.clone(), Some(&base), &ALL).unwrap();
    let bodies = recorder.bodies.lock().unwrap();
    assert_eq!(bodies.len(), 1);
    assert!(bodies[0].base.is_none());
    assert_eq!(decompress(&bodies[0].bytes), content);
}

#[test]
fn content_no_longer_than_its_base_is_never_an_append() {
    let old = b"same\n".to_vec();
    assert!(!extends(&old, &base_of(&old)));
    assert!(!extends(b"sa", &base_of(&old)));
    assert!(!extends(b"anything", &base_of(b"")));
}

#[test]
fn a_base_mismatch_is_answered_with_the_whole_file_once() {
    let old = b"first\n".to_vec();
    let mut content = old.clone();
    content.extend_from_slice(b"second\n");
    let recorder = Recorder::new(ALL, Some(409));
    send_artifact(
        &recorder,
        &artifact(),
        content.clone(),
        Some(&base_of(&old)),
        &ALL,
    )
    .unwrap();
    let bodies = recorder.bodies.lock().unwrap();
    assert_eq!(bodies.len(), 2, "one append, then one whole file");
    assert!(bodies[0].base.is_some());
    assert!(bodies[1].base.is_none());
    assert_eq!(decompress(&bodies[1].bytes), content);
}

#[test]
fn other_refusals_of_an_append_are_reported_not_retried() {
    let old = b"first\n".to_vec();
    let mut content = old.clone();
    content.extend_from_slice(b"second\n");
    let recorder = Recorder::new(ALL, Some(422));
    let error =
        send_artifact(&recorder, &artifact(), content, Some(&base_of(&old)), &ALL).unwrap_err();
    assert!(matches!(error, DaemonError::Http { status: 422, .. }));
    assert_eq!(recorder.bodies.lock().unwrap().len(), 1);
}

/// A queue with one synced upload of `old`, and `new` queued after it.
fn queued(
    old: &str,
    new: &str,
    again: RedactionConfig,
) -> (tempfile::TempDir, OfflineQueue, QueuedArtifact) {
    let tmp = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite3")).unwrap();
    let path = tmp.path().join("session.jsonl");
    std::fs::write(&path, old).unwrap();
    let first = queue.enqueue("claude-code", &path).unwrap();
    queue
        .mark_synced(&first.sha256, &first.source_path)
        .unwrap();
    std::fs::write(&path, new).unwrap();
    let second = queue
        .enqueue_with_redaction("claude-code", Path::new(&path), again)
        .unwrap();
    (tmp, queue, second)
}

#[test]
fn the_base_is_the_last_synced_upload_of_the_same_file() {
    let (_tmp, queue, row) = queued("{}\n", "{}\n{}\n", RedactionConfig::disabled());
    let base = queue
        .append_base(&row.sha256, &row.source_path)
        .unwrap()
        .expect("a synced, shorter upload of the same file");
    assert_eq!(base, base_of(b"{}\n"));
    assert!(extends(b"{}\n{}\n", &base));
}

#[test]
fn a_file_never_uploaded_before_has_no_base() {
    let tmp = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite3")).unwrap();
    let path = tmp.path().join("session.jsonl");
    std::fs::write(&path, "{}\n").unwrap();
    let row = queue.enqueue("claude-code", &path).unwrap();
    assert_eq!(
        queue.append_base(&row.sha256, &row.source_path).unwrap(),
        None
    );
}

#[test]
fn an_upload_under_other_redaction_settings_is_no_base() {
    let secrets = RedactionConfig {
        secrets: true,
        ..RedactionConfig::disabled()
    };
    let (_tmp, queue, row) = queued("{}\n", "{}\n{}\n", secrets);
    assert_eq!(
        queue.append_base(&row.sha256, &row.source_path).unwrap(),
        None
    );
}

#[test]
fn a_rewritten_file_finds_a_base_that_does_not_fit() {
    let (_tmp, queue, row) = queued("{}\n", "[]\n[]\n", RedactionConfig::disabled());
    let base = queue
        .append_base(&row.sha256, &row.source_path)
        .unwrap()
        .expect("the earlier upload is still the candidate");
    assert!(
        !extends(b"[]\n[]\n", &base),
        "and the prefix check rejects it"
    );
}
