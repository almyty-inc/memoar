use std::fs;
use std::io::{Cursor, Read, Write};

use super::fake::token_fixture;
use crate::artifact::redact_artifact;
use crate::enqueue::sha256_bytes;
use crate::error::DaemonError;
use crate::queue::OfflineQueue;
use crate::redaction::{RedactionConfig, redact_bytes};

#[test]
fn client_redaction_happens_before_hashing_and_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("session.jsonl");
    fs::write(
        &source,
        "api_key=Hx7-v4lue-9QzK2 user=person@example.com /Users/alice/project",
    )
    .unwrap();
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let artifact = queue
        .enqueue_with_redaction(
            "fixture",
            &source,
            RedactionConfig {
                secrets: true,
                email_addresses: true,
                home_paths: true,
            },
        )
        .unwrap();
    let bytes = fs::read(artifact.content_path()).unwrap();
    let content = String::from_utf8(bytes).unwrap();
    assert!(artifact.redacted);
    assert!(artifact.redaction_count >= 3);
    assert!(!content.contains("Hx7-v4lue-9QzK2"));
    assert!(!content.contains("person@example.com"));
    assert!(!content.contains("/Users/alice"));
    assert_eq!(artifact.sha256, sha256_bytes(content.as_bytes()));
}

#[test]
fn zip_redaction_repacks_entries_with_limits() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("session.zip");
    let cursor = Cursor::new(Vec::new());
    let mut writer = zip::ZipWriter::new(cursor);
    writer
        .start_file("session.jsonl", zip::write::SimpleFileOptions::default())
        .unwrap();
    writer.write_all(b"api_key=Hx7-v4lue-9QzK2").unwrap();
    let archive = writer.finish().unwrap().into_inner();
    fs::write(&source, archive).unwrap();

    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let artifact = queue
        .enqueue_with_redaction(
            "fixture",
            &source,
            RedactionConfig {
                secrets: true,
                ..RedactionConfig::disabled()
            },
        )
        .unwrap();
    let bytes = fs::read(artifact.content_path()).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut content = String::new();
    archive
        .by_name("session.jsonl")
        .unwrap()
        .read_to_string(&mut content)
        .unwrap();
    assert!(!content.contains("Hx7-v4lue-9QzK2"));
    assert!(content.contains("[REDACTED]"));
}

#[test]
fn opaque_sqlite_redaction_fails_closed() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("session.db");
    fs::write(&source, b"SQLite format 3\0opaque").unwrap();
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    assert!(matches!(
        queue.enqueue_with_redaction(
            "fixture",
            &source,
            RedactionConfig {
                secrets: true,
                ..RedactionConfig::disabled()
            }
        ),
        Err(DaemonError::UnsupportedRedaction(_))
    ));
    assert_eq!(queue.counts().unwrap().pending, 0);
}

#[test]
fn refuses_an_unscannable_artifact_that_still_shows_a_secret() {
    // Invalid UTF-8 means no pattern can be applied, so the artifact used
    // to be queued exactly as found while redaction was switched on. An
    // opaque database is refused for the same reason; this is the same
    // situation arriving through a different door.
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("capture.jsonl");
    let mut bytes = format!("token={} ", token_fixture()).into_bytes();
    bytes.extend_from_slice(&[0xff, 0xfe, 0x00]);
    fs::write(&source, &bytes).unwrap();

    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let error = queue
        .enqueue_with_redaction(
            "fixture",
            &source,
            RedactionConfig {
                secrets: true,
                ..RedactionConfig::disabled()
            },
        )
        .expect_err("an unscannable artifact holding a secret must not be queued");
    assert!(
        matches!(error, DaemonError::UnscannableSecret { .. }),
        "expected an unscannable-secret refusal, got: {error}"
    );
    assert_eq!(queue.counts().unwrap().pending, 0, "nothing may be queued");
}

#[test]
fn still_accepts_unscannable_bytes_that_hold_no_secret() {
    // Refusing every non-UTF-8 artifact would block ordinary captures, so
    // the refusal has to be about the secret, not about the encoding.
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("capture.bin");
    fs::write(&source, [0xff, 0xfe, 0x00, 0x41, 0x42]).unwrap();

    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let artifact = queue
        .enqueue_with_redaction(
            "fixture",
            &source,
            RedactionConfig {
                secrets: true,
                ..RedactionConfig::disabled()
            },
        )
        .expect("bytes with nothing to hide are still capturable");
    assert!(
        !artifact.redacted,
        "nothing was replaced, so nothing was redacted"
    );
    assert_eq!(artifact.redaction_count, 0);
}

#[test]
fn reports_redaction_only_when_something_was_replaced() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("capture.jsonl");
    fs::write(&source, format!("token={}", token_fixture())).unwrap();
    let queue = OfflineQueue::open(&temp.path().join("queue.sqlite3")).unwrap();
    let artifact = queue
        .enqueue_with_redaction(
            "fixture",
            &source,
            RedactionConfig {
                secrets: true,
                ..RedactionConfig::disabled()
            },
        )
        .unwrap();
    assert!(artifact.redacted);
    assert!(artifact.redaction_count > 0);
    let stored = fs::read_to_string(artifact.content_path()).unwrap();
    assert!(
        !stored.contains(&token_fixture()),
        "the secret reached the queue"
    );
}

/// A secret written two bytes to the character must not sail through.
///
/// ASCII encoded as UTF-16 is *valid UTF-8* — every other byte is a NUL, and a
/// NUL is a legal code point. So the artifact was reported scanned, no pattern
/// could match across the NULs, and the fail-closed check never ran, because it
/// only fires on bytes that are not UTF-8 at all. The key went up verbatim
/// under a receipt saying it had been scanned, which is the one outcome
/// redaction is supposed to make impossible.
#[test]
fn a_secret_stored_two_bytes_to_the_character_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let config = RedactionConfig {
        secrets: true,
        email_addresses: false,
        home_paths: false,
    };

    for (name, bom, little_endian) in [
        ("log-le.txt", [0xFF_u8, 0xFE], true),
        ("log-be.txt", [0xFE_u8, 0xFF], false),
        // No mark at all: half the bytes being NUL is the other tell.
        ("log-bare.txt", [b'a', 0x00], true),
    ] {
        let plain = "deploy with api_key=sk-live-Q8zT4lM2vZ7rN3kP";
        let mut bytes = if name == "log-bare.txt" {
            Vec::new()
        } else {
            bom.to_vec()
        };
        for unit in plain.encode_utf16() {
            bytes.extend_from_slice(&if little_endian {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        // The premise: these bytes really are valid UTF-8, which is why the
        // existing check could never see them.
        assert!(
            String::from_utf8(bytes.clone()).is_ok() || name != "log-bare.txt",
            "{name} should be valid UTF-8, which is the whole problem",
        );

        let path = temp.path().join(name);
        std::fs::write(&path, &bytes).unwrap();
        let error = redact_artifact(&path, &bytes, config)
            .expect_err("a secret it cannot rewrite must be refused, not uploaded");
        assert!(
            matches!(error, DaemonError::UnscannableSecret { .. }),
            "{name}: {error:?}",
        );
    }
}

/// And ordinary UTF-16 with nothing to hide is still captured.
#[test]
fn utf16_text_without_a_secret_is_still_captured() {
    let temp = tempfile::tempdir().unwrap();
    let config = RedactionConfig {
        secrets: true,
        email_addresses: false,
        home_paths: false,
    };
    let mut bytes = vec![0xFF, 0xFE];
    for unit in "the build finished in four seconds".encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    let path = temp.path().join("quiet.txt");
    std::fs::write(&path, &bytes).unwrap();

    let redacted = redact_artifact(&path, &bytes, config).expect("nothing here to refuse");
    assert_eq!(redacted.bytes, bytes, "untouched bytes for untouched text");
}

/// Redacting a transcript must leave a transcript, not a broken one.
///
/// A capture is JSON lines, and a line holds a shell command as a JSON-encoded
/// string — so a quote inside that command is stored as `\"`. The value classes
/// in the secret rules exclude `"` but not `\`, so the match ran on through the
/// backslash and the replacement dropped it, leaving a bare `"` that closed the
/// JSON string early. The line stopped being JSON.
///
/// That is not a cosmetic loss. Sixteen lines corrupted this way, out of 26,462
/// in one 71 MB transcript, were enough for the archive's parser to refuse the
/// file whole and throw away 14,042 turns — and 33 artifacts holding 257 MB
/// were refused for exactly this, by the agent that captured them.
#[test]
fn redacting_a_json_line_leaves_it_parseable() {
    let config = RedactionConfig {
        secrets: true,
        email_addresses: false,
        home_paths: true,
    };

    // Built rather than spelled: serde writes the escapes, so the fixture is
    // whatever a real capture would actually contain, not an approximation.
    let secret = format!("{}_{}", "sk", "a1b2c3d4e5f6g7h8i9j0k1l2");
    for command in [
        format!(r#"curl -s "https://example.invalid/v1?apikey={secret}" | head -c 400"#),
        format!("export API_KEY={secret} && echo \"done\""),
        format!(r#"Authorization: Bearer {secret}" >> /Users/someone/notes.txt"#),
    ] {
        let line = serde_json::to_string(&serde_json::json!({
            "type": "user",
            "uuid": "0191cafe-0000-7000-8000-00000000000a",
            "message": { "content": command },
        }))
        .unwrap();
        // The fixture has to be valid before the redactor sees it, or the test
        // would pass by feeding in something already broken.
        serde_json::from_str::<serde_json::Value>(&line).expect("the fixture must start as JSON");

        let redacted = redact_bytes(line.as_bytes(), config);
        assert!(redacted.scanned, "a JSON line is text and must be scanned");
        assert!(
            redacted.replacements > 0,
            "nothing was redacted, so this fixture proves nothing: {line}"
        );
        let out = String::from_utf8(redacted.bytes).expect("redaction must leave valid UTF-8");
        assert!(
            !out.contains(&secret),
            "the secret survived redaction: {out}"
        );
        serde_json::from_str::<serde_json::Value>(&out).unwrap_or_else(|error| {
            panic!("redaction broke the JSON line ({error}): {out}");
        });
    }
}

#[test]
fn email_mask_preserves_json_escapes_and_home_mask_covers_claude_slugs() {
    let config = RedactionConfig {
        email_addresses: true,
        home_paths: true,
        ..RedactionConfig::disabled()
    };
    for escape in [r"\n", r"\t", r"\r", r"\b", r"\f", r"\u000a", r"\\"] {
        let line =
            format!(r#"{{"text":"{escape}name@example.invalid /-Users-fixture-work/project"}}"#);
        let masked = redact_bytes(line.as_bytes(), config);
        let result = String::from_utf8(masked.bytes).unwrap();
        serde_json::from_str::<serde_json::Value>(&result).unwrap();
        assert!(result.contains(&format!("{escape}[REDACTED_EMAIL]")));
        assert!(result.contains("/[REDACTED_PROJECT]/project"));
        assert!(!result.contains("fixture"));
    }
}

#[test]
fn home_paths_inside_generated_filenames_and_encoded_urls_are_masked() {
    let config = RedactionConfig {
        home_paths: true,
        ..RedactionConfig::disabled()
    };
    let input = b"tmp-Users-fixture-work file%2F-Users-fixture-work %2fUsers%2ffixture%2fwork";
    let result = redact_bytes(input, config);
    let text = String::from_utf8(result.bytes).unwrap();
    assert!(!text.contains("fixture"));
    assert_eq!(
        redact_bytes(input, RedactionConfig::disabled()).bytes,
        input
    );
    assert_eq!(result.replacements, 3);
}

#[test]
fn stronger_path_mask_redeclares_unchanged_files_once_and_never_weakens_masks() {
    let dir = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&dir.path().join("queue.sqlite3")).unwrap();
    let file = dir.path().join("conversation.json");
    fs::write(&file, r#"{"mapping":{}}"#).unwrap();
    let mut masks = RedactionConfig {
        secrets: true,
        email_addresses: true,
        home_paths: false,
    };
    let original = queue
        .enqueue_with_redaction("fixture", &file, masks)
        .unwrap();
    queue
        .mark_synced(&original.sha256, &original.source_path)
        .unwrap();
    masks.home_paths = true;
    masks.secrets = false;
    assert!(!queue.refresh_masked_file("fixture", &file, masks).unwrap());
    masks.secrets = true;
    assert!(!queue.refresh_masked_file("other", &file, masks).unwrap());
    assert!(queue.refresh_masked_file("fixture", &file, masks).unwrap());
    let pending = queue.pending(10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].sha256, original.sha256);
    assert!(
        pending[0]
            .upload_path()
            .starts_with("/home/[REDACTED_USER]/")
    );
    assert!(!queue.refresh_masked_file("fixture", &file, masks).unwrap());
    queue
        .mark_synced(&original.sha256, &original.source_path)
        .unwrap();
    assert!(!queue.refresh_masked_file("fixture", &file, masks).unwrap());
    fs::write(&file, "changed on disk").unwrap();
    assert!(!queue.refresh_masked_file("fixture", &file, masks).unwrap());
}

#[test]
fn turning_off_path_masking_only_affects_future_captures() {
    let dir = tempfile::tempdir().unwrap();
    let queue = OfflineQueue::open(&dir.path().join("queue.sqlite3")).unwrap();
    let path = dir.path().join("session.jsonl");
    fs::write(&path, "{}\n").unwrap();
    let before = RedactionConfig {
        home_paths: true,
        ..Default::default()
    };
    let after = RedactionConfig::disabled();
    let row = queue
        .enqueue_with_redaction("codex", &path, before)
        .unwrap();
    queue.mark_synced(&row.sha256, &row.source_path).unwrap();
    assert!(
        queue
            .already_queued(&path, &fs::metadata(&path).unwrap(), after)
            .unwrap()
    );
    fs::write(&path, "{}\n{}\n").unwrap();
    assert!(
        !queue
            .already_queued(&path, &fs::metadata(&path).unwrap(), after)
            .unwrap()
    );
}
