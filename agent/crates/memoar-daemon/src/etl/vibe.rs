//! Follow the committed Vibe generation, never directories left by past saves.
use super::{Transcript, readers::small, sha256_bytes};
use serde_json::Value;
use std::fs;
use std::path::Path;

fn checked(path: &Path, hash: &str, left: &mut u64) -> Option<Value> {
    let bytes = small(path, *left)?;
    *left -= bytes.len() as u64;
    if sha256_bytes(bytes.trim_ascii()) != hash {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

pub(super) fn read(path: &Path, bytes: &[u8]) -> Option<Transcript> {
    let pointer: Value = serde_json::from_slice(bytes).ok()?;
    let dir = path.parent()?;
    let native = pointer["session_id"].as_str()?;
    if pointer["store_format"] != "mistral.vibe.unified-session-store/v1"
        || dir.file_name()?.to_str()? != native
    {
        return None;
    }
    let gen_id = pointer["generation"].as_str()?;
    if gen_id.len() != 16 || !gen_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let generations = dir.join("generations");
    let generation = generations.join(gen_id);
    let chunks = dir.join("chunks");
    if generations.is_symlink() || generation.is_symlink() || chunks.is_symlink() {
        return None;
    }
    let mut left = super::MAX_ARTIFACT_BYTES;
    let manifest = checked(
        &generation.join("manifest.json"),
        pointer["manifest_sha256"].as_str()?,
        &mut left,
    )?;
    if manifest["session_id"] != native
        || manifest["generation"] != gen_id
        || manifest["snapshot_sequence"] != pointer["snapshot_sequence"]
    {
        return None;
    }
    let mut records = vec![];
    for hash in manifest["projection_state"]["chunks"].as_array()? {
        let key = hash.as_str()?;
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let mut chunk = checked(&chunks.join(format!("{key}.json")), key, &mut left)?;
        for row in chunk.as_array_mut()? {
            if row["sessionId"] != native {
                return None;
            }
            records.push(row.take());
        }
    }
    if fs::read(path).ok()?.as_slice() != bytes {
        return None;
    }
    records.sort_by_key(|r| r["createdAt"].as_i64());
    Some(Transcript {
        native: native.to_owned(),
        records,
        started: None,
    })
}
