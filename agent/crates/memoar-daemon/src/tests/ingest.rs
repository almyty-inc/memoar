//! Compressed and append uploads against an archive on a socket.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

use crate::enqueue::sha256_bytes;
use crate::queue::OfflineQueue;
use crate::sync::SyncEngine;
use crate::transport::HttpTransport;

/// One request as the archive saw it.
#[derive(Debug, Clone)]
struct Seen {
    line: String,
    head: String,
    body: Vec<u8>,
}

impl Seen {
    fn header(&self, name: &str) -> Option<String> {
        self.head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case(name)
                .then(|| value.trim().to_owned())
        })
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Seen> {
    let mut bytes = Vec::new();
    let mut buffer = [0_u8; 8192];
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
            break (end, length);
        }
    };
    while bytes.len() < end + 4 + length {
        let read = stream.read(&mut buffer).ok().filter(|read| *read > 0)?;
        bytes.extend_from_slice(&buffer[..read]);
    }
    let head = String::from_utf8_lossy(&bytes[..end]).into_owned();
    let (line, head) = head.split_once("\r\n").unwrap_or((&head, ""));
    Some(Seen {
        line: line.to_owned(),
        head: head.to_owned(),
        body: bytes[end + 4..end + 4 + length].to_vec(),
    })
}

/// An archive that reports `capabilities`, is missing every hash, accepts
/// every manifest, and answers an append with `append_status`.
fn spawn_archive(
    capabilities: &'static str,
    append_status: u16,
) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let log = Arc::new(Mutex::new(Vec::new()));
    let seen = log.clone();
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            let Ok(mut stream) = connection else { return };
            let Some(request) = read_request(&mut stream) else {
                continue;
            };
            let json = |body: &[u8]| serde_json::from_slice::<serde_json::Value>(body).unwrap();
            let (status, reply) = if request.line.starts_with("GET /v1/capabilities ") {
                (200, capabilities.to_owned())
            } else if request.line.starts_with("POST /v1/ingest/delta ") {
                let hashes = json(&request.body)["hashes"].clone();
                (200, serde_json::json!({ "missing": hashes }).to_string())
            } else if request.line.starts_with("POST /v1/ingest/manifests ") {
                let body = json(&request.body);
                let count = body["artifacts"].as_array().map_or(0, Vec::len);
                let receipt = serde_json::json!({
                    "batchId": body["batchId"], "accepted": count, "duplicate": 0,
                    "queuedAt": "2026-12-27T00:00:00Z",
                });
                (202, receipt.to_string())
            } else if request.line.contains("?base=") {
                (append_status, r#"{"code":"base_mismatch"}"#.to_owned())
            } else {
                (201, "{}".to_owned())
            };
            seen.lock().unwrap().push(request);
            let reply = format!(
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    (endpoint, log)
}

const MACHINE: &str = "00000000-0000-4000-8000-000000000001";
const MODERN: &str = r#"{"contractVersion":"1","ingest":{"zstd":true,"append":true,"attachments":false,"maxArtifactBytes":1073741824}}"#;

fn puts(log: &Arc<Mutex<Vec<Seen>>>) -> Vec<Seen> {
    log.lock()
        .unwrap()
        .iter()
        .filter(|seen| seen.line.starts_with("PUT "))
        .cloned()
        .collect()
}

fn unzstd(bytes: &[u8]) -> Vec<u8> {
    let mut plain = Vec::new();
    ruzstd::decoding::StreamingDecoder::new(bytes)
        .unwrap()
        .read_to_end(&mut plain)
        .unwrap();
    plain
}

/// A session synced once, then grown, then synced again.
type Synced = (Vec<Seen>, Vec<u8>, Vec<u8>, OfflineQueue);

fn grow_and_sync(append_status: u16) -> (Synced, tempfile::TempDir) {
    let (endpoint, log) = spawn_archive(MODERN, append_status);
    let tmp = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite3")).unwrap();
    let path = tmp.path().join("session.jsonl");
    let first = "{\"type\":\"user\",\"text\":\"one\"}\n"
        .repeat(40)
        .into_bytes();
    std::fs::write(&path, &first).unwrap();
    queue.enqueue("claude-code", &path).unwrap();
    let engine = SyncEngine::new(HttpTransport::new(endpoint, "token").without_pauses());
    assert_eq!(engine.drain(&queue, MACHINE).unwrap().uploaded, 1);
    let mut grown = first.clone();
    grown.extend_from_slice(b"{\"type\":\"assistant\",\"text\":\"two\"}\n");
    std::fs::write(&path, &grown).unwrap();
    queue.enqueue("claude-code", &path).unwrap();
    assert_eq!(engine.drain(&queue, MACHINE).unwrap().uploaded, 1);
    let seen = puts(&log);
    ((seen, first, grown, queue), tmp)
}

#[test]
fn a_grown_session_sends_only_its_new_lines_compressed() {
    let ((puts, first, grown, queue), _tmp) = grow_and_sync(201);
    assert_eq!(puts.len(), 2, "{puts:#?}");
    let whole = &puts[0];
    assert!(whole.line.starts_with(&format!(
        "PUT /v1/ingest/artifacts/{} ",
        sha256_bytes(&first)
    )));
    assert_eq!(whole.header("content-encoding").as_deref(), Some("zstd"));
    assert_eq!(unzstd(&whole.body), first);

    let append = &puts[1];
    let expected = format!(
        "PUT /v1/ingest/artifacts/{}?base={}&offset={} ",
        sha256_bytes(&grown),
        sha256_bytes(&first),
        first.len()
    );
    assert!(append.line.starts_with(&expected), "{}", append.line);
    assert_eq!(append.header("content-encoding").as_deref(), Some("zstd"));
    assert_eq!(unzstd(&append.body), &grown[first.len()..]);
    assert_eq!(
        append.header("x-memoar-source").as_deref(),
        Some("claude-code")
    );
    assert_eq!(queue.ingest_ceiling(), Some(1 << 30));
}

#[test]
fn a_base_the_archive_does_not_recognise_is_followed_by_the_whole_file() {
    let ((puts, first, grown, _queue), _tmp) = grow_and_sync(409);
    assert_eq!(puts.len(), 3, "{puts:#?}");
    assert!(puts[1].line.contains("?base="));
    assert!(!puts[2].line.contains("?base="));
    assert_eq!(puts[2].header("content-encoding").as_deref(), Some("zstd"));
    assert_eq!(unzstd(&puts[2].body), grown);
    assert_ne!(grown, first);
}

#[test]
fn an_archive_without_ingest_capabilities_gets_plain_whole_files() {
    let (endpoint, log) = spawn_archive(r#"{"contractVersion":"1"}"#, 201);
    let tmp = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite3")).unwrap();
    queue.record_ingest_ceiling(Some(1 << 30)).unwrap();
    let path = tmp.path().join("session.jsonl");
    std::fs::write(&path, "{}\n").unwrap();
    queue.enqueue("claude-code", &path).unwrap();
    let engine = SyncEngine::new(HttpTransport::new(endpoint, "token").without_pauses());
    engine.drain(&queue, MACHINE).unwrap();
    std::fs::write(&path, "{}\n{}\n").unwrap();
    queue.enqueue("claude-code", &path).unwrap();
    engine.drain(&queue, MACHINE).unwrap();
    let puts = puts(&log);
    assert_eq!(puts.len(), 2);
    for put in &puts {
        assert!(!put.line.contains("?base="), "{}", put.line);
        assert_eq!(put.header("content-encoding"), None);
    }
    assert_eq!(puts[1].body, b"{}\n{}\n");
    assert_eq!(queue.ingest_ceiling(), None, "the old ceiling is forgotten");
}

#[test]
fn an_archive_that_cannot_be_asked_gets_todays_upload() {
    let transport = HttpTransport::new("http://127.0.0.1:9/v1", "token");
    use crate::manifest::SyncTransport;
    assert_eq!(
        transport.ingest_capabilities(),
        crate::capabilities::IngestCapabilities::default()
    );
}
