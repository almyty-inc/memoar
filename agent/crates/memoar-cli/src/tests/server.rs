//! Turning a typed server address into an archive endpoint.

use std::io::{Read, Write};
use std::net::TcpListener;

use crate::server::{endpoint_candidates, probe_archive};

#[test]
fn a_bare_host_is_tried_with_and_without_v1_over_https() {
    assert_eq!(
        endpoint_candidates(" memoar.example/ ").unwrap(),
        ["https://memoar.example/v1", "https://memoar.example"]
    );
}

#[test]
fn an_address_ending_in_v1_is_taken_as_it_is() {
    assert_eq!(
        endpoint_candidates("https://memoar.example/v1").unwrap(),
        ["https://memoar.example/v1"]
    );
}

#[test]
fn this_computer_is_served_over_http() {
    assert_eq!(
        endpoint_candidates("localhost:3000").unwrap()[0],
        "http://localhost:3000/v1"
    );
    assert_eq!(
        endpoint_candidates("127.0.0.1:8080").unwrap()[0],
        "http://127.0.0.1:8080/v1"
    );
}

#[test]
fn nothing_or_another_scheme_is_refused() {
    assert!(endpoint_candidates("  ").is_err());
    assert!(endpoint_candidates("ftp://memoar.example").is_err());
}

/// Answers `/v1/capabilities` only, as an archive with its API under /v1.
fn archive() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut head = [0_u8; 2048];
            let read = stream.read(&mut head).unwrap_or(0);
            let request = String::from_utf8_lossy(&head[..read]).into_owned();
            let (status, body) = if request.starts_with("GET /v1/capabilities ") {
                ("200 OK", r#"{"contractVersion":"9.9.9","connectors":[]}"#)
            } else {
                ("404 Not Found", r#"{"title":"Not found"}"#)
            };
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    host
}

#[test]
fn a_bare_host_finds_the_archive_under_v1_and_its_version() {
    let host = archive();
    let found = probe_archive(&host).unwrap();
    assert_eq!(found.endpoint, format!("http://{host}/v1"));
    assert_eq!(found.contract_version, "9.9.9");
}

#[test]
fn a_server_that_is_not_an_archive_is_refused_with_the_address() {
    let error = probe_archive("http://127.0.0.1:1").unwrap_err();
    assert!(
        error.message.contains("http://127.0.0.1:1/v1"),
        "{}",
        error.message
    );
}
