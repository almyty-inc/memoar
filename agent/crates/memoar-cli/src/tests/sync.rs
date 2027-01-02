use memoar_daemon::RedactionConfig;
use serde_json::{Value, json};
use std::fs;

use super::mock::{configured_paths, spawn_mock_api, spawn_mock_api_with_workspace};
use crate::args::SyncArgs;
use crate::config::{load_config, save_config};
use crate::sync::sync;

#[test]
fn http_sync_negotiates_uploads_raw_bytes_and_submits_manifest() {
    let (endpoint, requests, server) = spawn_mock_api(6, None);
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, &endpoint);
    let session = paths.home.join(".claude/projects/-fixture/session.jsonl");
    fs::create_dir_all(session.parent().unwrap()).unwrap();
    fs::write(&session, b"{\"type\":\"user\"}\n").unwrap();
    let result = sync(
        &SyncArgs {
            watch: false,
            interval_seconds: 1,
            debounce_seconds: 1,
            max_cycles: 0,
            ..SyncArgs::default()
        },
        false,
        &paths,
    )
    .unwrap();
    assert_eq!(result.data["sync"]["uploaded"], 1);
    server.join().unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests[2].path, "/v1/capabilities");
    assert_eq!(requests[3].path, "/v1/ingest/delta");
    assert!(requests[4].path.starts_with("/v1/ingest/artifacts/"));
    assert_eq!(requests[4].body, b"{\"type\":\"user\"}\n");
    assert_eq!(requests[5].path, "/v1/ingest/manifests");
}

#[test]
fn queued_files_go_first_and_new_uploads_share_one_machine_token() {
    for source in ["claude-code", "claude-web", "chatgpt-web-file"] {
        check_delivery_order(source);
    }
}

fn check_delivery_order(source: &str) {
    let (endpoint, requests, server) = spawn_mock_api(10, None);
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, &endpoint);
    let dir = paths.home.join(".claude/projects/-fixture");
    fs::create_dir_all(&dir).unwrap();
    fs::create_dir_all(&paths.data_dir).unwrap();
    // Spelled unlike the scan's path, as a mixed-separator path is on Windows.
    let first = if source == "claude-code" {
        dir.join("./old.jsonl")
    } else {
        paths.data_dir.join("queued.json")
    };
    fs::write(&first, b"{\"type\":\"user\"}\n").unwrap();
    let queue = memoar_daemon::OfflineQueue::open(&paths.queue_file()).unwrap();
    queue.enqueue(source, &first).unwrap();
    fs::write(dir.join("new.jsonl"), b"{\"type\":\"assistant\"}\n").unwrap();
    let result = sync(&SyncArgs::default(), true, &paths).unwrap();
    assert_eq!(result.data["sync"]["uploaded"], 2);
    assert_eq!(result.data["captured"], 1);
    server.join().unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests[4].body, b"{\"type\":\"user\"}\n");
    assert_eq!(requests[5].path, "/v1/ingest/manifests");
    assert_eq!(requests[8].body, b"{\"type\":\"assistant\"}\n");
    assert_eq!(requests[9].path, "/v1/ingest/manifests");
}

#[test]
fn sync_captures_the_memory_files_of_projects_the_archive_knows() {
    // What the agents on this machine are told is part of the archive: a
    // transcript cannot be read for what it was without the instructions it
    // was produced under. Which directories are projects is not something
    // the agent can know by looking, so it asks the archive, which knows
    // because every transcript names the directory it was recorded in.
    let temp = tempfile::tempdir().unwrap();
    // Inside the capture home, because that is the only place a
    // server-supplied workspace is now allowed to point.
    let project = temp.path().join("fixture-home/project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("AGENTS.md"), "project rules").unwrap();

    let (endpoint, requests, server) =
        spawn_mock_api_with_workspace(9, None, project.to_string_lossy().into_owned());
    let paths = configured_paths(&temp, &endpoint);
    fs::create_dir_all(paths.home.join(".claude")).unwrap();
    fs::write(paths.home.join(".claude/CLAUDE.md"), "be terse").unwrap();
    let session = paths.home.join(".claude/projects/-fixture/session.jsonl");
    fs::create_dir_all(session.parent().unwrap()).unwrap();
    fs::write(&session, b"{\"type\":\"user\"}\n").unwrap();

    let result = sync(
        &SyncArgs {
            watch: false,
            interval_seconds: 1,
            debounce_seconds: 1,
            max_cycles: 0,
            ..SyncArgs::default()
        },
        false,
        &paths,
    )
    .unwrap();

    assert_eq!(result.data["memory"]["found"], 2, "one global, one project");
    assert_eq!(result.data["memory"]["uploaded"], 2);
    assert_eq!(result.data["memory"]["recorded"], 2);
    server.join().unwrap();

    let requests = requests.lock().unwrap();
    let captured: Vec<Value> = requests
        .iter()
        .filter(|request| request.path == "/v1/memory")
        .map(|request| serde_json::from_slice(&request.body).unwrap())
        .collect();
    assert_eq!(captured.len(), 2);
    let project_file = captured
        .iter()
        .find(|body| body["scope"] == "project")
        .expect("the project's own AGENTS.md");
    assert_eq!(project_file["text"], "project rules");
    assert!(
        project_file["readers"]
            .as_array()
            .unwrap()
            .contains(&json!("codex")),
        "the tools that read this path, not the one that wrote it"
    );
    // A machine token, not the user session: this is capture.
    assert!(
        requests
            .iter()
            .find(|request| request.path == "/v1/memory")
            .unwrap()
            .headers
            .contains("authorization: Bearer machine-token")
    );
}

/// A workspace is a string the server chose, and it was being used as a
/// local read root on the strength of "absolute and a directory" alone.
/// An archive that is compromised, or simply wrong, could answer
/// `"workspace": "/Users/someone-else"` and this machine would read that
/// directory's instruction files and upload them. The server does not get
/// to choose which local files the client reads.
#[test]
fn a_workspace_outside_the_capture_home_is_never_read() {
    let temp = tempfile::tempdir().unwrap();
    let elsewhere = temp.path().join("someone-else");
    fs::create_dir_all(&elsewhere).unwrap();
    fs::write(elsewhere.join("AGENTS.md"), "not this machine's to send").unwrap();

    let (endpoint, requests, server) =
        spawn_mock_api_with_workspace(5, None, elsewhere.to_string_lossy().into_owned());
    let paths = configured_paths(&temp, &endpoint);
    fs::create_dir_all(paths.home.join(".claude")).unwrap();
    fs::write(paths.home.join(".claude/CLAUDE.md"), "be terse").unwrap();

    let result = sync(
        &SyncArgs {
            watch: false,
            interval_seconds: 1,
            debounce_seconds: 1,
            max_cycles: 0,
            ..SyncArgs::default()
        },
        false,
        &paths,
    )
    .unwrap();

    assert_eq!(
        result.data["memory"]["found"], 1,
        "only this home's own instruction file"
    );
    server.join().unwrap();
    let requests = requests.lock().unwrap();
    assert!(
        !requests.iter().any(|request| {
            String::from_utf8_lossy(&request.body).contains("not this machine's to send")
        }),
        "a directory the user never nominated was read and uploaded"
    );
}

/// Redaction was applied to transcripts and to nothing else.
///
/// Somebody who ran `memoar login --redact-secrets` had their sessions
/// scrubbed and their `~/.claude/CLAUDE.md`, every project `AGENTS.md` and
/// every `~/.claude/projects/*/memory/*.md` uploaded byte for byte — which
/// are precisely the files a connection string or an API key gets pasted
/// into, and they had been told masking was on.
#[test]
fn a_secret_in_an_instruction_file_is_masked_before_it_leaves() {
    let temp = tempfile::tempdir().unwrap();
    let (endpoint, requests, server) = spawn_mock_api(5, None);
    let paths = configured_paths(&temp, &endpoint);
    let mut config = load_config(&paths).unwrap();
    config.redaction = RedactionConfig {
        secrets: true,
        email_addresses: false,
        home_paths: false,
    };
    save_config(&paths, &config).unwrap();
    fs::create_dir_all(paths.home.join(".claude")).unwrap();
    // A value that looks like a key: the scanner leaves words such as
    // "do-not-upload" alone, as it should. Assembled at runtime so the
    // repository's own secret scan does not flag it.
    let key = ["sk", "liveQ8zT4lM2Vw7Kx9"].join("-");
    fs::write(
        paths.home.join(".claude/CLAUDE.md"),
        format!("Use the staging archive.\nANTHROPIC_API_KEY={key}\n"),
    )
    .unwrap();

    let result = sync(
        &SyncArgs {
            watch: false,
            interval_seconds: 1,
            debounce_seconds: 1,
            max_cycles: 0,
            ..SyncArgs::default()
        },
        false,
        &paths,
    )
    .unwrap();

    assert_eq!(result.data["memory"]["uploaded"], 1);
    server.join().unwrap();
    let requests = requests.lock().unwrap();
    let sent: Vec<String> = requests
        .iter()
        .filter(|request| request.path == "/v1/memory")
        .map(|request| String::from_utf8_lossy(&request.body).into_owned())
        .collect();
    assert_eq!(sent.len(), 1);
    assert!(
        !sent[0].contains(&key),
        "the key went up under a receipt saying masking was on: {}",
        sent[0]
    );
    assert!(
        // Any marker: the `sk-` rule claims this key before the key/value
        // rule can, so it reads `[REDACTED_TOKEN]`.
        sent[0].contains("[REDACTED") && sent[0].contains("ANTHROPIC_API_KEY="),
        "masked, not dropped — the rest of the file is still the archive's: {}",
        sent[0]
    );
}

#[test]
fn scoped_backfill_uploads_only_the_requested_sessions() {
    let (endpoint, requests, server) = spawn_mock_api(6, None);
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, &endpoint);
    for (name, body) in [
        (".claude/projects/-fixture/session.jsonl", "selected"),
        (".codex/sessions/2026/01/01/rollout-other.jsonl", "other"),
        (".claude/CLAUDE.md", "standing instructions"),
    ] {
        let path = paths.home.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }
    let args = SyncArgs {
        session_sources: vec!["claude-code".into()],
        ..SyncArgs::default()
    };
    let report = sync(&args, true, &paths).unwrap();
    server.join().unwrap();
    assert_eq!(report.data["sync"]["uploaded"], 1);
    assert_eq!(report.data["memory"]["found"], 0);
    assert_eq!(requests.lock().unwrap()[4].body, b"selected");
}

#[test]
fn scoped_backfill_masks_paths_in_the_header_and_manifest_even_for_clean_content() {
    let (endpoint, requests, server) = spawn_mock_api(6, None);
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, &endpoint);
    let mut config = load_config(&paths).unwrap();
    config.redaction.home_paths = true;
    save_config(&paths, &config).unwrap();
    let session = paths
        .home
        .join(".claude/projects/-Users-fixture-private/session.jsonl");
    fs::create_dir_all(session.parent().unwrap()).unwrap();
    fs::write(&session, "clean").unwrap();
    let args = SyncArgs {
        session_sources: vec!["claude-code".into()],
        ..SyncArgs::default()
    };
    let report = sync(&args, true, &paths).unwrap();
    server.join().unwrap();
    assert_eq!(report.data["sync"]["uploaded"], 1);
    let requests = requests.lock().unwrap();
    assert_eq!(requests[4].body, b"clean");
    let manifest: Value = serde_json::from_slice(&requests[5].body).unwrap();
    let path = manifest["artifacts"][0]["sourcePath"].as_str().unwrap();
    assert!(!path.contains("fixture"));
    assert!(path.starts_with("/home/[REDACTED_USER]/"));
    assert!(path.ends_with("/session.jsonl"));
    let encoded = path
        .replace('/', "%2F")
        .replace('[', "%5B")
        .replace(']', "%5D");
    assert!(requests[4].headers.contains(&encoded));
    assert!(!requests[4].headers.contains("fixture-private"));
}

#[test]
fn scoped_backfill_refuses_unknown_sources_and_unrelated_queued_files() {
    let temp = tempfile::tempdir().unwrap();
    let paths = configured_paths(&temp, "http://127.0.0.1:1/v1");
    let mut args = SyncArgs {
        session_sources: vec!["not-a-source".into()],
        plan: true,
        ..SyncArgs::default()
    };
    assert!(sync(&args, true, &paths).is_err());
    let file = temp.path().join("other.jsonl");
    fs::write(&file, "other").unwrap();
    let queue = memoar_daemon::OfflineQueue::open(&paths.queue_file()).unwrap();
    queue.enqueue("codex", &file).unwrap();
    args.session_sources = vec!["claude-code".into()];
    args.plan = false;
    let Err(error) = sync(&args, true, &paths) else {
        panic!("unrelated pending file accepted")
    };
    assert!(error.message.contains("Nothing uploaded"));
    assert_eq!(queue.counts().unwrap().pending, 1);
}
