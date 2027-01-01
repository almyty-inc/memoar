//! Round trips against the examples of the Agent Trace specification,
//! version 0.1.0 (<https://agent-trace.dev>, CC BY 4.0). The fixtures in
//! `fixtures/spec` are the specification's examples. In sections 6.2 and 7.2
//! the vendor's tool name, URLs and metadata key are replaced by
//! `example-agent`, `api.example.com` and `com.example`. Nothing else differs.

use crate::emit::{session_of_uri, trace_for};
use crate::link::{CommitLink, LinkOrigin, LinkedFile, LinkedRange};
use crate::record::{TraceFile, TraceRecord, VcsType, parse_records};
use chrono::{TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

const FULL: &str = include_str!("../../fixtures/spec/full-record.json");
const MINIMAL: &str = include_str!("../../fixtures/spec/minimal.json");
const RANGES: &str = include_str!("../../fixtures/spec/attribution-ranges.json");
const HASH: &str = include_str!("../../fixtures/spec/content-hash.json");
const LINKED: &str = include_str!("../../fixtures/spec/linked-resources.json");
const METADATA: &str = include_str!("../../fixtures/spec/metadata.json");

/// The partial examples of sections 6.3, 6.6 and 6.8 show only `files`.
#[derive(Serialize, Deserialize)]
struct FilesOnly {
    files: Vec<TraceFile>,
}

fn value(text: &str) -> Value {
    serde_json::from_str(text).expect("fixture is JSON")
}

#[test]
fn whole_records_survive_a_round_trip_unchanged() {
    for text in [FULL, MINIMAL] {
        let record = TraceRecord::parse(text).expect("a valid record");
        let written = serde_json::to_value(&record).expect("serializes");
        assert_eq!(written, value(text));
        let again = TraceRecord::parse(&record.to_json().expect("json")).expect("reparses");
        assert_eq!(again, record);
    }
}

#[test]
fn the_full_example_reads_as_the_specification_describes() {
    let record = TraceRecord::parse(FULL).expect("a valid record");
    assert_eq!(
        record.git_revision(),
        Some("a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0")
    );
    assert_eq!(record.files.len(), 2);
    let parser = &record.files[0].conversations[0];
    assert_eq!(parser.ranges[0].start_line, 42);
    assert_eq!(
        parser.ranges[0].content_hash.as_deref(),
        Some("murmur3:9f2e8a1b")
    );
    let related = parser.related.as_ref().expect("related");
    assert_eq!(related[0].kind, "session");
    let metadata = record.metadata.as_ref().expect("metadata");
    assert_eq!(metadata.get("confidence"), Some(&json!(0.95)));
}

#[test]
fn partial_examples_survive_a_round_trip_unchanged() {
    for text in [RANGES, HASH, LINKED] {
        let files: FilesOnly = serde_json::from_str(text).expect("files parse");
        assert_eq!(
            serde_json::to_value(&files).expect("serializes"),
            value(text)
        );
    }
    let ranges: FilesOnly = serde_json::from_str(RANGES).expect("files parse");
    let conversations = &ranges.files[0].conversations;
    assert_eq!(conversations.len(), 2);
    assert_eq!(conversations[0].ranges.len(), 3);
}

#[test]
fn vendor_metadata_is_kept_as_written() {
    let mut record = TraceRecord::parse(MINIMAL).expect("a valid record");
    let metadata: Map<String, Value> =
        serde_json::from_value(value(METADATA)["metadata"].clone()).expect("object");
    record.metadata = Some(metadata.clone());
    let again = TraceRecord::parse(&record.to_json().expect("json")).expect("reparses");
    assert_eq!(again.metadata, Some(metadata));
}

#[test]
fn every_version_control_system_of_section_6_4_is_read() {
    for (kind, revision, expected) in [
        (
            "git",
            "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0",
            VcsType::Git,
        ),
        ("jj", "kkmpptxz", VcsType::Jj),
        ("hg", "a1b2c3d4e5f6", VcsType::Hg),
    ] {
        let mut record = value(MINIMAL);
        record["vcs"] = json!({ "type": kind, "revision": revision });
        let parsed = TraceRecord::parse(&record.to_string()).expect("valid");
        assert_eq!(parsed.vcs.as_ref().map(|v| v.kind), Some(expected));
    }
}

#[test]
fn unknown_keys_at_every_level_are_kept() {
    let mut record = value(MINIMAL);
    record["x_top"] = json!(1);
    record["files"][0]["x_file"] = json!(2);
    record["files"][0]["conversations"][0]["x_conversation"] = json!(3);
    record["files"][0]["conversations"][0]["ranges"][0]["x_range"] = json!(4);
    let parsed = TraceRecord::parse(&record.to_string()).expect("valid");
    assert_eq!(serde_json::to_value(&parsed).expect("serializes"), record);
}

#[test]
fn records_that_break_the_schema_are_refused() {
    let cases = [
        ("version", json!("one")),
        ("id", json!("not-a-uuid")),
        ("timestamp", json!("yesterday")),
    ];
    for (field, bad) in cases {
        let mut record = value(MINIMAL);
        record[field] = bad;
        assert!(TraceRecord::parse(&record.to_string()).is_err(), "{field}");
    }
    let mut backwards = value(MINIMAL);
    backwards["files"][0]["conversations"][0]["ranges"][0] =
        json!({ "start_line": 9, "end_line": 3 });
    assert!(TraceRecord::parse(&backwards.to_string()).is_err());
    let mut zero = value(MINIMAL);
    zero["files"][0]["conversations"][0]["ranges"][0] = json!({ "start_line": 0, "end_line": 3 });
    assert!(TraceRecord::parse(&zero.to_string()).is_err());
    let mut short_sha = value(MINIMAL);
    short_sha["vcs"] = json!({ "type": "git", "revision": "a1b2c3d" });
    assert!(TraceRecord::parse(&short_sha.to_string()).is_err());
    let mut contributor = value(MINIMAL);
    contributor["files"][0]["conversations"][0]["contributor"] = json!({ "type": "robot" });
    assert!(TraceRecord::parse(&contributor.to_string()).is_err());
}

#[test]
fn a_note_can_hold_one_record_an_array_or_json_lines() {
    let one = TraceRecord::parse(MINIMAL).expect("valid");
    let line = one.to_json().expect("json");
    assert_eq!(parse_records(MINIMAL).expect("object").len(), 1);
    assert_eq!(
        parse_records(&format!("[{line},{line}]"))
            .expect("array")
            .len(),
        2
    );
    assert_eq!(
        parse_records(&format!("{line}\n{line}\n"))
            .expect("lines")
            .len(),
        2
    );
    assert!(parse_records("  \n").expect("empty").is_empty());
}

#[test]
fn memoar_records_round_trip_and_name_their_session() {
    let link = CommitLink {
        tool: "claude-code".to_string(),
        native_session_id: "00000000-0000-4000-8000-000000000001".to_string(),
        commit_sha: "0123456789abcdef0123456789abcdef01234567".to_string(),
        repository: Some("https://example.com/owner/repo".to_string()),
        committed_at: Utc.with_ymd_and_hms(2026, 5, 1, 12, 0, 0).unwrap(),
        turns_from: Some(Utc.with_ymd_and_hms(2026, 5, 1, 11, 0, 0).unwrap()),
        turns_to: Some(Utc.with_ymd_and_hms(2026, 5, 1, 11, 30, 0).unwrap()),
        files: vec![LinkedFile {
            path: "src/lib.rs".to_string(),
            ranges: vec![LinkedRange {
                start_line: 3,
                end_line: 9,
            }],
        }],
        pull_requests: Vec::new(),
        origin: LinkOrigin::Detected,
        trace: None,
    };
    let record = trace_for(&link, Some("claude-example-1")).expect("a record");
    let parsed = TraceRecord::parse(&record.to_json().expect("json")).expect("valid");
    assert_eq!(parsed, record);
    assert_eq!(parsed.version, "0.1.0");
    let conversation = &parsed.files[0].conversations[0];
    let model = conversation
        .contributor
        .as_ref()
        .and_then(|c| c.model_id.as_deref());
    assert_eq!(model, Some("anthropic/claude-example-1"));
    let session = conversation.url.as_deref().and_then(session_of_uri);
    assert_eq!(
        session,
        Some(("claude-code".to_string(), link.native_session_id.clone()))
    );
    assert_eq!(trace_for(&link, None).map(|r| r.id), Some(record.id));
}
