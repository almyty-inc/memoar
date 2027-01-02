//! The upload hold at the HTTP boundary: a pause that comes after the engine
//! last asked, while a rate limit is waited out, between a refused append and
//! the whole file, or while a token is minted, still keeps the bytes back.
//! A hold charges nothing, and after it lifts the upload goes once.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::hold::Hold;
use crate::memory::MemorySync;
use crate::queue::OfflineQueue;
use crate::sync::SyncEngine;
use crate::transport::HttpTransport;

const MACHINE: &str = "00000000-0000-4000-8000-000000000001";
const PLAIN: &str = r#"{"contractVersion":"1"}"#;
const APPEND: &str =
    r#"{"contractVersion":"1","ingest":{"append":true,"maxArtifactBytes":1073741824}}"#;

type Log = Arc<Mutex<Vec<String>>>;

/// The request line, after the whole request has been read.
fn read_line(stream: &mut TcpStream) -> Option<String> {
    let (mut bytes, mut buffer) = (Vec::new(), [0_u8; 8192]);
    let (end, length) = loop {
        let read = stream.read(&mut buffer).ok().filter(|read| *read > 0)?;
        bytes.extend_from_slice(&buffer[..read]);
        if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&bytes[..end]).to_ascii_lowercase();
            let length = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            break (end + 4, length);
        }
    };
    while bytes.len() < end + length {
        let read = stream.read(&mut buffer).ok().filter(|read| *read > 0)?;
        bytes.extend_from_slice(&buffer[..read]);
    }
    let head = String::from_utf8_lossy(&bytes[..end]).into_owned();
    let body: serde_json::Value =
        serde_json::from_slice(&bytes[end..end + length]).unwrap_or_default();
    Some(format!("{}\n{body}", head.lines().next().unwrap_or("")))
}

/// An archive missing every hash. The first `refusals` whole uploads are
/// answered 429 with a one-second `Retry-After`, an append is refused with
/// 409, and the log holds each request line as it arrived.
fn spawn_archive(capabilities: &'static str, refusals: usize) -> (String, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let log: Log = Arc::default();
    let seen = log.clone();
    std::thread::spawn(move || {
        let mut refused = 0;
        for connection in listener.incoming() {
            let Ok(mut stream) = connection else { return };
            let Some(request) = read_line(&mut stream) else {
                continue;
            };
            let (line, body) = request.split_once('\n').unwrap();
            let body: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
            let (status, reply) = if line.starts_with("GET /v1/capabilities ") {
                (200, capabilities.to_owned())
            } else if line.starts_with("POST /v1/ingest/delta ") {
                (
                    200,
                    serde_json::json!({ "missing": body["hashes"] }).to_string(),
                )
            } else if line.starts_with("POST /v1/ingest/manifests ") {
                let count = body["artifacts"].as_array().map_or(0, Vec::len);
                let receipt = serde_json::json!({ "batchId": body["batchId"],
                    "accepted": count, "duplicate": 0, "queuedAt": "2027-01-02T00:00:00Z" });
                (202, receipt.to_string())
            } else if line.starts_with("POST /v1/memory ") {
                (201, r#"{"revision":{}}"#.to_owned())
            } else if line.contains("?base=") {
                (409, r#"{"code":"base_mismatch"}"#.to_owned())
            } else if refused < refusals {
                refused += 1;
                (429, "{}".to_owned())
            } else {
                (201, "{}".to_owned())
            };
            seen.lock().unwrap().push(format!("{status} {line}"));
            let reply = format!(
                "HTTP/1.1 {status} X\r\nretry-after: 1\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    (endpoint, log)
}

fn count(log: &Log, prefix: &str) -> usize {
    let log = log.lock().unwrap();
    log.iter().filter(|line| line.starts_with(prefix)).count()
}

/// Everything held while `paused` is set.
fn flag(paused: Arc<AtomicBool>) -> impl Fn() -> Result<Hold, crate::DaemonError> + Send + Sync {
    move || {
        Ok(if paused.load(Ordering::SeqCst) {
            Hold::everything()
        } else {
            Hold::default()
        })
    }
}

fn queue_with(temp: &tempfile::TempDir, text: &str) -> OfflineQueue {
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let path = temp.path().join("session.jsonl");
    std::fs::write(&path, text).unwrap();
    queue.enqueue("claude-code", &path).unwrap();
    queue
}

/// Pending as it was queued: no attempt charged, nothing in retry or synced.
fn untouched(queue: &OfflineQueue) {
    let waiting = queue.pending(10).unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].attempts, 0, "{waiting:?}");
    assert_eq!(waiting[0].last_error, None);
    let counts = queue.counts().unwrap();
    assert_eq!((counts.retry, counts.synced), (0, 0));
}

#[test]
fn a_pause_during_a_rate_limit_wait_sends_nothing_more_and_resume_uploads_once() {
    let (endpoint, log) = spawn_archive(PLAIN, 1);
    let paused = Arc::new(AtomicBool::new(false));
    let during_wait = paused.clone();
    let transport = HttpTransport::new(endpoint, "token")
        .with_wait(move |_| during_wait.store(true, Ordering::SeqCst))
        .with_hold(flag(paused.clone()));
    let engine = SyncEngine::new(transport).with_source_filter(flag(paused.clone()));
    let temp = tempfile::tempdir().unwrap();
    let queue = queue_with(&temp, "{\"type\":\"user\"}\n");

    let report = engine.drain(&queue, MACHINE).unwrap();

    assert_eq!((report.uploaded, report.failed), (0, 0));
    assert_eq!(count(&log, "429 PUT "), 1);
    assert_eq!(count(&log, "201 PUT "), 0, "no second PUT after the wait");
    assert_eq!(count(&log, "202 POST /v1/ingest/manifests"), 0);
    untouched(&queue);

    paused.store(false, Ordering::SeqCst);
    let report = engine.drain(&queue, MACHINE).unwrap();
    assert_eq!(report.uploaded, 1);
    assert_eq!(count(&log, "201 PUT "), 1, "exactly one successful upload");
    assert_eq!(count(&log, "202 POST /v1/ingest/manifests"), 1);
    assert!(queue.pending(10).unwrap().is_empty());
}

#[test]
fn a_pause_after_a_refused_append_keeps_the_whole_file_back() {
    let (endpoint, log) = spawn_archive(APPEND, 0);
    let resumed = Arc::new(AtomicBool::new(false));
    let (seen, lifted) = (log.clone(), resumed.clone());
    // Paused the moment the archive has answered the append with 409.
    let hold = move || {
        let refused = seen
            .lock()
            .unwrap()
            .iter()
            .any(|line| line.starts_with("409 "));
        Ok(if refused && !lifted.load(Ordering::SeqCst) {
            Hold::sources(["claude-code"])
        } else {
            Hold::default()
        })
    };
    let engine = SyncEngine::new(HttpTransport::new(endpoint, "token").with_hold(hold));
    let temp = tempfile::tempdir().unwrap();
    let first = "{\"type\":\"user\",\"text\":\"one\"}\n".repeat(20);
    let queue = queue_with(&temp, &first);
    assert_eq!(engine.drain(&queue, MACHINE).unwrap().uploaded, 1);
    let grown = format!("{first}{{\"type\":\"assistant\"}}\n");
    std::fs::write(temp.path().join("session.jsonl"), &grown).unwrap();
    queue
        .enqueue("claude-code", &temp.path().join("session.jsonl"))
        .unwrap();

    let report = engine.drain(&queue, MACHINE).unwrap();

    assert_eq!((report.uploaded, report.failed), (0, 0));
    assert_eq!(count(&log, "409 PUT "), 1);
    assert_eq!(count(&log, "201 PUT "), 1, "only the first sync's upload");
    assert_eq!(count(&log, "202 POST /v1/ingest/manifests"), 1);
    let waiting = queue.pending(10).unwrap();
    assert_eq!((waiting.len(), waiting[0].attempts), (1, 0));

    resumed.store(true, Ordering::SeqCst);
    assert_eq!(engine.drain(&queue, MACHINE).unwrap().uploaded, 1);
    assert_eq!(count(&log, "201 PUT "), 2);
    assert_eq!(count(&log, "202 POST /v1/ingest/manifests"), 2);
}

#[test]
fn a_pause_while_a_token_is_minted_sends_nothing() {
    let (endpoint, log) = spawn_archive(PLAIN, 0);
    let paused = Arc::new(AtomicBool::new(false));
    let during_mint = paused.clone();
    let mint: crate::TokenMinter = Box::new(move || {
        during_mint.store(true, Ordering::SeqCst);
        Ok(("fresh".to_owned(), None))
    });
    let transport = HttpTransport::with_minter(endpoint, "stale", None, Some(mint))
        .with_hold(flag(paused.clone()));
    let engine = SyncEngine::new(transport).with_source_filter(flag(paused));
    let temp = tempfile::tempdir().unwrap();
    let queue = queue_with(&temp, "{}\n");

    let report = engine.drain(&queue, MACHINE).unwrap();

    assert_eq!(report.uploaded, 0);
    let log = log.lock().unwrap().clone();
    assert!(
        log.iter().all(|line| line.contains("GET /v1/capabilities")),
        "only the public capability question went out: {log:?}"
    );
    untouched(&queue);
}

#[test]
fn a_pause_during_the_memory_sweep_stops_the_files_after_it() {
    let (endpoint, log) = spawn_archive(PLAIN, 0);
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    let project = temp.path().join("repo");
    for (path, text) in [
        (home.join(".claude/CLAUDE.md"), "be terse"),
        (project.join("AGENTS.md"), "project rules"),
    ] {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    // Paused once the first file has gone.
    let seen = log.clone();
    let hold = move || {
        let sent = seen
            .lock()
            .unwrap()
            .iter()
            .any(|line| line.contains("/memory"));
        Ok(if sent {
            Hold::everything()
        } else {
            Hold::default()
        })
    };
    let transport = HttpTransport::new(endpoint, "token").with_hold(hold);
    let mut sweep = MemorySync::new();

    let report = sweep.run(
        &transport,
        &home,
        &[project],
        MACHINE,
        "2027-01-02T00:00:00Z",
    );

    assert_eq!((report.found, report.uploaded, report.failed), (2, 1, 0));
    assert_eq!(count(&log, "201 POST /v1/memory"), 1);
}
