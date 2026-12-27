//! A chat service's file goes up with its media type and its name.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;

use crate::manifest::SyncTransport;
use crate::queue::{QueueStatus, QueuedArtifact};
use crate::transport::HttpTransport;

/// Accepts one upload, answers 201 and hands back the request head in lower case.
fn one_upload() -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        let mut bytes = Vec::new();
        let mut buffer = [0_u8; 4096];
        while !bytes.windows(4).any(|part| part == b"\r\n\r\n") {
            let read = stream.read(&mut buffer).unwrap_or(0);
            if read == 0 {
                break;
            }
            bytes.extend_from_slice(&buffer[..read]);
        }
        let _ = send.send(String::from_utf8_lossy(&bytes).to_ascii_lowercase());
        let _ = stream
            .write_all(b"HTTP/1.1 201 Created\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}");
    });
    (endpoint, receive)
}

fn file(content_type: Option<&str>, file_name: Option<&str>) -> QueuedArtifact {
    QueuedArtifact {
        sha256: "b".repeat(64),
        size: 3,
        source: "claude-web-file".to_owned(),
        source_path: "/data/account-sync/claude/files/f1".to_owned(),
        local_path: None,
        modified_at: "2026-12-01T00:00:00Z".to_owned(),
        status: QueueStatus::Pending,
        attempts: 0,
        last_error: None,
        redacted: false,
        redaction_count: 0,
        path_masks: Default::default(),
        content_type: content_type.map(str::to_owned),
        file_name: file_name.map(str::to_owned),
    }
}

fn head_of(artifact: &QueuedArtifact) -> String {
    let (endpoint, head) = one_upload();
    HttpTransport::new(endpoint, "token")
        .without_pauses()
        .upload(artifact, b"abc".to_vec())
        .unwrap();
    head.recv().unwrap()
}

#[test]
fn a_file_upload_carries_its_media_type_and_encoded_name() {
    let head = head_of(&file(Some("application/pdf"), Some("Bericht für Q4.pdf")));
    assert!(
        head.contains("x-memoar-source: claude-web-file\r\n"),
        "{head}"
    );
    assert!(
        head.contains("x-memoar-content-type: application/pdf\r\n"),
        "{head}"
    );
    assert!(
        head.contains("x-memoar-file-name: bericht%20f%c3%bcr%20q4.pdf\r\n"),
        "{head}"
    );
}

#[test]
fn other_artifacts_and_invalid_media_types_send_no_file_headers() {
    let head = head_of(&file(None, None));
    assert!(!head.contains("x-memoar-content-type"), "{head}");
    assert!(!head.contains("x-memoar-file-name"), "{head}");
    let head = head_of(&file(Some("image/png\r\nx-evil: 1"), None));
    assert!(!head.contains("x-memoar-content-type"), "{head}");
    assert!(!head.contains("x-evil"), "{head}");
}
