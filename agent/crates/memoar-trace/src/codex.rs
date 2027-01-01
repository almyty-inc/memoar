//! The trail of a Codex rollout.
//!
//! Codex edits through `apply_patch` envelopes, either as their own tool call
//! or inside a shell call. The envelope names files but no line numbers, so
//! Codex edits carry paths only. Commits and pull requests come from the
//! output of calls whose input could have made them. The session identity is
//! the `id` in `session_meta`, as in the server's parser.

use crate::trail::{
    EventKind, SessionTrail, commits, opens_review, patched_files, printed_commits,
    printed_reviews, timestamp,
};
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;

/// The capture source name of Codex.
pub const TOOL: &str = "codex";

const CALLS: [&str; 3] = ["function_call", "custom_tool_call", "local_shell_call"];
const OUTPUTS: [&str; 2] = ["function_call_output", "custom_tool_call_output"];

/// Read a Codex rollout. Lines that are not JSON are skipped.
#[must_use]
pub fn read(text: &str) -> SessionTrail {
    let mut trail = SessionTrail {
        tool: TOOL.to_string(),
        ..SessionTrail::default()
    };
    let mut inputs: HashMap<String, String> = HashMap::new();
    for line in text.lines() {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(payload) = record.get("payload") else {
            continue;
        };
        let at = timestamp(record.get("timestamp").and_then(Value::as_str));
        match record.get("type").and_then(Value::as_str) {
            Some("session_meta") => meta(payload, &mut trail),
            Some("turn_context") => {
                if let Some(model) = payload.get("model").and_then(Value::as_str) {
                    trail.model = Some(model.to_string());
                }
            }
            Some("response_item") => {
                if let Some(at) = at {
                    item(payload, at, &mut inputs, &mut trail);
                }
            }
            _ => {}
        }
    }
    trail
}

fn meta(payload: &Value, trail: &mut SessionTrail) {
    if trail.native_session_id.is_empty()
        && let Some(id) = payload.get("id").and_then(Value::as_str)
    {
        trail.native_session_id = id.to_string();
    }
    if trail.cwd.is_none() {
        trail.cwd = payload
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::to_string);
    }
}

fn item(
    payload: &Value,
    at: DateTime<Utc>,
    inputs: &mut HashMap<String, String>,
    trail: &mut SessionTrail,
) {
    let kind = payload.get("type").and_then(Value::as_str).unwrap_or("");
    let call_id = payload.get("call_id").and_then(Value::as_str);
    if CALLS.contains(&kind) {
        let input = call_input(payload);
        for path in patched_files(&input) {
            trail.push(
                at,
                EventKind::Edit {
                    path,
                    ranges: Vec::new(),
                },
            );
        }
        if let Some(id) = call_id {
            inputs.insert(id.to_string(), input);
        }
    } else if OUTPUTS.contains(&kind) {
        let Some(input) = call_id.and_then(|id| inputs.get(id)) else {
            return;
        };
        let output = strings(payload.get("output"));
        if commits(input) {
            let mut seen: Vec<String> = Vec::new();
            for sha in printed_commits(&output) {
                if !seen.contains(&sha) {
                    seen.push(sha.clone());
                    trail.push(at, EventKind::Commit { sha });
                }
            }
        }
        if opens_review(input) {
            for url in printed_reviews(&output) {
                trail.push(at, EventKind::PullRequest { url });
            }
        }
    }
}

/// Everything a call was given, as text: `arguments` is JSON in a string,
/// `input` is plain text, `action` is an object.
fn call_input(payload: &Value) -> String {
    let mut text = String::new();
    if let Some(arguments) = payload.get("arguments").and_then(Value::as_str) {
        match serde_json::from_str::<Value>(arguments) {
            Ok(parsed) => text.push_str(&strings(Some(&parsed))),
            Err(_) => text.push_str(arguments),
        }
    }
    for key in ["input", "action"] {
        let part = strings(payload.get(key));
        if !part.is_empty() {
            text.push('\n');
            text.push_str(&part);
        }
    }
    text
}

/// Every string inside a JSON value, one per line, in document order. An
/// output can be a string, a JSON string of `{ output }`, or a list of parts.
fn strings(value: Option<&Value>) -> String {
    let mut parts = Vec::new();
    collect(value, &mut parts);
    parts.join("\n")
}

fn collect(value: Option<&Value>, parts: &mut Vec<String>) {
    match value {
        Some(Value::String(text)) => match serde_json::from_str::<Value>(text) {
            Ok(inner @ (Value::Object(_) | Value::Array(_))) => {
                let mut nested = Vec::new();
                collect(Some(&inner), &mut nested);
                parts.extend(nested);
            }
            _ => parts.push(text.clone()),
        },
        Some(Value::Array(items)) => items.iter().for_each(|i| collect(Some(i), parts)),
        Some(Value::Object(map)) => map.values().for_each(|v| collect(Some(v), parts)),
        _ => {}
    }
}
