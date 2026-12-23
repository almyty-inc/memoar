//! Optional local readers share one canonical encoder, queue and upload format.
//! Raw database files, local config and recovery logs stay on the device.
mod blocks;
mod deepseek;
mod kimi;
mod readers;
#[cfg(test)]
mod tests;
mod trae;
mod vibe;

use crate::{enqueue::sha256_bytes, error::DaemonError, transport::MAX_ARTIFACT_BYTES};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn selected(enabled: &std::collections::HashSet<String>, id: &str) -> bool {
    enabled.contains(id) || (enabled.is_empty() && !memoar_connectors::local_profile(id))
}

fn id(key: &str) -> String {
    let h = sha256_bytes(key.as_bytes());
    format!(
        "{}-{}-5{}-a{}-{}",
        &h[..8],
        &h[8..12],
        &h[13..16],
        &h[17..20],
        &h[20..32]
    )
}

fn date(v: &Value) -> Option<String> {
    if let Some(n) = v.as_i64() {
        return DateTime::<Utc>::from_timestamp_millis(n).map(|d| d.to_rfc3339());
    }
    DateTime::parse_from_rfc3339(v.as_str()?)
        .ok()
        .map(|d| d.to_utc().to_rfc3339())
}

fn field<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| v[*k].as_str().filter(|s| !s.trim().is_empty()))
}

struct Transcript {
    native: String,
    records: Vec<Value>,
    started: Option<String>,
}

pub(super) fn workspace(source: &str, path: &Path) -> Option<String> {
    readers::workspace(source, path)
}

pub(super) fn bundle(
    source: &str,
    path: &Path,
    bytes: &[u8],
    workspace: Option<&str>,
    modified: &str,
) -> Result<Vec<u8>, DaemonError> {
    let invalid = || DaemonError::Undecodable {
        path: path.to_owned(),
        message: format!("Unrecognised or incomplete {source} session"),
    };
    let docs = if source == "trae" {
        trae::read(path).ok_or_else(invalid)?
    } else {
        vec![readers::read(source, path, bytes).ok_or_else(invalid)?]
    };
    let sessions: Vec<_> = docs
        .into_iter()
        .filter_map(|doc| normalize(source, doc, workspace, modified))
        .collect();
    let result =
        serde_json::to_vec(&json!({"memoarBundle":"0.2.0","localCapture":1,"sessions":sessions}))
            .map_err(|_| invalid())?;
    if result.len() as u64 > MAX_ARTIFACT_BYTES {
        return Err(DaemonError::TooLarge {
            path: path.to_owned(),
            size: result.len() as u64,
            limit: MAX_ARTIFACT_BYTES,
        });
    }
    Ok(result)
}

fn normalize(
    source: &str,
    doc: Transcript,
    workspace: Option<&str>,
    modified: &str,
) -> Option<Value> {
    let sid = id(&format!("{source}:{}", doc.native));
    let mut turns = Vec::<Value>::new();
    let mut models = std::collections::BTreeSet::new();
    let mut input = 0u64;
    let mut output = 0u64;
    let mut last_time = doc.started.unwrap_or_else(|| modified.to_owned());
    for row in doc.records {
        let message = row.get("message").filter(|m| m.is_object()).unwrap_or(&row);
        let raw_role = field(message, &["role"])
            .or_else(|| field(&row, &["type"]))
            .unwrap_or("");
        let role = match raw_role {
            "user" if row["synthetic_reason"].is_null() => "user",
            "gemini" | "model" | "assistant" | "reasoning" => "assistant",
            "tool" | "tool_result" => "tool",
            _ => continue,
        };
        let ordinal = turns.len();
        let tid = id(&format!("{sid}/{ordinal}"));
        let content = blocks::extract(&row, message, &tid, role);
        if content.is_empty() {
            continue;
        }
        let time = date(&row["timestamp"])
            .or_else(|| date(&row["createdAt"]))
            .unwrap_or(last_time);
        last_time = time.clone();
        let mut turn = json!({"id":tid,"ordinal":ordinal,"parentId":turns.last().map(|t|&t["id"]),"role":role,"createdAt":time,"blocks":content});
        if let Some(model) =
            field(message, &["model", "model_id"]).or_else(|| field(&row, &["model", "model_id"]))
        {
            models.insert(model.to_owned());
            turn["model"] = json!(model);
        }
        let usage = &row["tokens"];
        let i = usage["input"].as_u64().unwrap_or_default();
        let o = usage["output"].as_u64().unwrap_or_default();
        if i != 0 || o != 0 {
            input = input.saturating_add(i);
            output = output.saturating_add(o);
            turn["tokens"] = json!({"input":i,"output":o});
        }
        turns.push(turn);
    }
    if turns.is_empty() {
        return None;
    }
    // A local capture has no authenticated owner on disk. The ingest parser
    // stamps both identities from its trusted seed before saving anything.
    let placeholder = "0191cafe-0000-7000-8000-000000000001";
    let title = turns
        .iter()
        .filter(|t| t["role"] == "user")
        .find_map(|t| {
            t["blocks"]
                .as_array()?
                .iter()
                .find_map(|b| b["text"].as_str())
        })
        .map(|t| t.chars().take(100).collect::<String>())
        .unwrap_or_else(|| format!("{source} imported session"));
    Some(json!({
 "id":sid,"source":{"tool":source,"vendor":source,"version":"v1","nativeSessionId":doc.native,"machineId":placeholder},
 "workspace":{"path":workspace.unwrap_or("/memoar/no-workspace")},
 "createdAt":turns[0]["createdAt"],"updatedAt":last_time,"title":title,"models":models,
 "tokenTotals":{"input":input,"output":output},
 "visibility":{"scope":"private","ownerId":placeholder},
 "provenance":[{"kind":"import","capturedAt":modified}],
 "turns":turns}))
}
