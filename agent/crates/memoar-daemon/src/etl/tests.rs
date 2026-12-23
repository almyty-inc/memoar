use super::*;
use std::fs;
const AT: &str = "2026-01-02T03:04:05Z";

fn session(source: &str, raw: &str) -> Value {
    let b = bundle(
        source,
        Path::new("/example/session/agents/main/file.jsonl"),
        raw.as_bytes(),
        None,
        AT,
    )
    .unwrap();
    let v: Value = serde_json::from_slice(&b).unwrap();
    v["sessions"][0].clone()
}

#[test]
fn gemini_edits_and_resets_are_replayed_before_counting() {
    let raw = r#"{"sessionId":"one"}
{"id":"a","type":"user","content":"start"}
{"id":"b","type":"gemini","content":"partial"}
{"id":"b","type":"gemini","content":"complete","tokens":{"input":3,"output":5},"toolCalls":[{"id":"t","name":"read","result":[{"functionResponse":{"response":{"output":"done"}}}]}]}"#;
    let full = session("gemini-cli", raw);
    assert_eq!(full["turns"].as_array().unwrap().len(), 2);
    assert_eq!(full["turns"][1]["blocks"][2]["text"], "done");
    assert_eq!(full["tokenTotals"]["input"], 3);
    let reset = session(
        "gemini-cli",
        &format!(
            "{}\n{}",
            raw, r#"{"$set":{"messages":[{"id":"a","type":"user","content":"edited"}]}}"#
        ),
    );
    assert_eq!(reset["id"], full["id"]);
    assert_eq!(reset["turns"][0]["id"], full["turns"][0]["id"]);
    assert_eq!(reset["title"], "edited");
    assert_eq!(reset["turns"].as_array().unwrap().len(), 1);
}

#[test]
fn profiles_only_emit_transcript_fields() {
    for (source, line) in [
        (
            "qwen-code",
            r#"{"uuid":"1","sessionId":"a","type":"user","message":{"role":"user","parts":[{"text":"question"}]}}"#,
        ),
        (
            "kimi-cli",
            r#"{"role":"user","content":[{"type":"text","text":"question"}]}"#,
        ),
        ("grok-cli", r#"{"type":"user","content":"question"}"#),
        (
            "qoder",
            r#"{"type":"user","message":{"content":"question"}}"#,
        ),
        (
            "qoder-cli",
            r#"{"type":"user","message":{"role":"user","content":"question"}}"#,
        ),
        (
            "codebuddy",
            r#"{"type":"user","message":{"role":"user","content":"question"}}"#,
        ),
    ] {
        let v = session(
            source,
            &format!("{}\n{}", r#"{"type":"system","content":"skip"}"#, line),
        );
        assert_eq!(v["title"], "question");
        assert_eq!(v["source"]["tool"], source);
        assert!(!v.to_string().contains("skip"));
        assert!(bundle(source, Path::new("x.jsonl"), b"{\"config\":true}", None, AT).is_err());
    }
}

#[test]
fn vibe_follows_only_hashed_chunks_of_the_committed_generation() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("one");
    let g = dir.join("generations/0000000000000001");
    fs::create_dir_all(&g).unwrap();
    fs::create_dir(dir.join("chunks")).unwrap();
    let rows =
        br#"[{"type":"message","sessionId":"one","role":"user","content":[{"text":"hello"}]}]"#;
    let key = sha256_bytes(rows);
    let chunk = dir.join(format!("chunks/{key}.json"));
    fs::write(&chunk, rows).unwrap();
    let manifest=json!({"generation":"0000000000000001","session_id":"one","snapshot_sequence":1,"projection_state":{"chunks":[key]}}).to_string();
    fs::write(g.join("manifest.json"), &manifest).unwrap();
    let ptr=json!({"generation":"0000000000000001","session_id":"one","snapshot_sequence":1,"manifest_sha256":sha256_bytes(manifest.as_bytes()),"store_format":"mistral.vibe.unified-session-store/v1"}).to_string();
    let path = dir.join("CURRENT");
    fs::write(&path, &ptr).unwrap();
    let run = || bundle("mistral-vibe", &path, ptr.as_bytes(), None, AT);
    assert!(String::from_utf8(run().unwrap()).unwrap().contains("hello"));
    fs::write(&chunk, b"[]").unwrap();
    assert!(run().is_err());
}

#[test]
#[ignore = "Read-only audit of local files. Prints aggregate counts only."]
fn local_audit() {
    use memoar_connectors::{OperatingSystem, SOURCES, files_for_source};
    let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap());
    for spec in SOURCES
        .iter()
        .filter(|s| memoar_connectors::local_profile(s.id))
    {
        let files = files_for_source(spec, &home, OperatingSystem::current()).unwrap();
        let (mut parsed, mut empty, mut invalid, mut turns) = (0, 0, 0, 0);
        for p in &files {
            let Some(b) = readers::small(p, MAX_ARTIFACT_BYTES) else {
                invalid += 1;
                continue;
            };
            match bundle(spec.id, p, &b, workspace(spec.id, p).as_deref(), AT) {
                Ok(buf) => {
                    let value: Value = serde_json::from_slice(&buf).unwrap();
                    if let Some(ts) = value["sessions"][0]["turns"].as_array() {
                        parsed += 1;
                        turns += ts.len();
                    } else {
                        empty += 1;
                    }
                }
                Err(_) => invalid += 1,
            }
        }
        eprintln!(
            "{} files={} parsed={parsed} turns={turns} empty={empty} invalid={invalid}",
            spec.id,
            files.len()
        );
    }
}

#[test]
fn deepseek_uses_the_latest_generation_and_all_zstd_frames() {
    use memoar_connectors::{OperatingSystem, files_for_source_with_env, source};
    use ruzstd::encoding::{CompressionLevel, compress_to_vec};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("sessions/project/one");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("session.v3.jsonl.zstd");
    let mut bytes = vec![];
    for row in [
        r#"{"type":"session","version":3,"id":"one","cwd":"/work"}"#,
        r#"{"type":"user/message","time":1234567890000,"data":{"role":"user","content":[{"type":"text","text":"question"}]}}"#,
        r#"{"type":"assistant/message","data":{"message":{"role":"assistant","content":[{"type":"text","text":"answer"}]}}}"#,
    ] {
        bytes.extend(compress_to_vec(
            format!("{row}\n").as_bytes(),
            CompressionLevel::Fastest,
        ));
    }
    fs::write(&file, &bytes).unwrap();
    fs::write(dir.join("session.jsonl"), []).unwrap();
    fs::write(dir.join("session-settings.jsonl"), []).unwrap();
    let src = source("deepseek-harness").unwrap();
    assert!(memoar_connectors::local_profile(src.id));
    let paths = files_for_source_with_env(src, tmp.path(), OperatingSystem::Linux, |_| {
        Some(tmp.path().to_owned())
    })
    .unwrap();
    assert_eq!(paths, vec![file.clone()]);
    assert_eq!(workspace(src.id, &file).as_deref(), Some("/work"));
    let b = bundle(src.id, &file, &bytes, None, AT).unwrap();
    let v: Value = serde_json::from_slice(&b).unwrap();
    assert_eq!(v["sessions"][0]["turns"][1]["blocks"][0]["text"], "answer");
    bytes.pop();
    assert!(bundle(src.id, &file, &bytes, None, AT).is_err());
}

#[test]
fn kimi_code_reads_committed_events_once() {
    let raw = r#"{"type":"turn.prompt","input":[{"type":"text","text":"question"}]}
{"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":"question"}]}}
{"type":"context.append_loop_event","event":{"type":"content.part","part":{"type":"text","text":"answer"}}}"#;
    let out = session("kimi-code", raw);
    assert_eq!(out["turns"].as_array().unwrap().len(), 2);
    assert_eq!(out["turns"][1]["blocks"][0]["text"], "answer");
}

#[test]
fn trae_queues_only_selected_messages_and_masks_them_before_upload() {
    use crate::{OfflineQueue, RedactionConfig};
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("state.vscdb");
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute_batch(
        "CREATE TABLE ItemTable (key TEXT,value TEXT);
 INSERT INTO ItemTable VALUES ('settings','private_other_data');",
    )
    .unwrap();
    let data = json!({"sessions":{"one":{"messages":[{"role":"user","content":"hello reader@example.invalid"}]},"two":{"messages":[{"role":"user","content":"bye"}]}}});
    db.execute(
        "INSERT INTO ItemTable VALUES ('memento/icube-ai-agent-storage',?1)",
        [data.to_string()],
    )
    .unwrap();
    drop(db);
    let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite")).unwrap();
    let row = queue
        .enqueue_with_redaction(
            "trae",
            &file,
            RedactionConfig {
                email_addresses: true,
                ..RedactionConfig::disabled()
            },
        )
        .unwrap();
    assert_eq!(
        memoar_connectors::wire_source(&row.source),
        "canonical-bundle"
    );
    assert_eq!(row.source, "trae");
    let saved = fs::read_to_string(row.local_path.unwrap()).unwrap();
    assert!(!saved.contains("private_other_data") && !saved.contains("reader@example.invalid"));
    let value: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(value["sessions"].as_array().unwrap().len(), 2);
}

#[test]
fn no_local_profile_is_implicit_and_repeated_scans_are_idempotent() {
    use crate::{OfflineQueue, capture_sources};
    use memoar_connectors::OperatingSystem;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join(".gemini/tmp/project/chats");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("session-demo.jsonl");
    let raw = r#"{"sessionId":"one"}
{"type":"user","id":"a","content":"start"}"#;
    fs::write(&file, raw).unwrap();
    let queue = OfflineQueue::open(&tmp.path().join("queue.sqlite")).unwrap();
    let run =
        |enabled| capture_sources(&queue, tmp.path(), OperatingSystem::Linux, &enabled).unwrap();
    assert_eq!(run(Default::default()), 0);
    let enabled = std::collections::HashSet::from(["gemini-cli".to_owned()]);
    assert_eq!(run(enabled.clone()), 1);
    assert_eq!(run(enabled.clone()), 0);
    fs::write(
        file,
        format!(
            "{raw}\n{}",
            r#"{"type":"gemini","id":"b","content":"answer"}"#
        ),
    )
    .unwrap();
    assert_eq!(run(enabled), 1);
}
