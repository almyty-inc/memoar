//! The trail of a Claude Code transcript.
//!
//! Edits come from the tool results of `Edit`, `MultiEdit` and `Write`, whose
//! `structuredPatch` hunks give the new line ranges. A `Write` that created a
//! file has no hunks and covers the whole file. Commits and pull requests come
//! from the output of `Bash` calls whose command could have made them.
//!
//! The session identity follows the server's parser: a sidechain transcript
//! is `<sessionId>:agent:<agentId>`, anything else is its `sessionId`.

use crate::trail::{
    EventKind, LineRange, SessionTrail, commits, opens_review, printed_commits, printed_reviews,
    timestamp, whole_file,
};
use serde_json::Value;
use std::collections::HashMap;

/// The capture source name of Claude Code.
pub const TOOL: &str = "claude-code";

/// Read a Claude Code transcript. Lines that are not JSON are skipped.
#[must_use]
pub fn read(text: &str) -> SessionTrail {
    let mut trail = SessionTrail {
        tool: TOOL.to_string(),
        ..SessionTrail::default()
    };
    let mut commands: HashMap<String, String> = HashMap::new();
    for line in text.lines() {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if trail.native_session_id.is_empty() {
            trail.native_session_id = identity(&record).unwrap_or_default();
        }
        if trail.cwd.is_none() {
            trail.cwd = text_at(&record, "cwd");
        }
        let Some(at) = timestamp(record.get("timestamp").and_then(Value::as_str)) else {
            continue;
        };
        let content = record.pointer("/message/content").and_then(Value::as_array);
        match record.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                if let Some(model) = record.pointer("/message/model").and_then(Value::as_str) {
                    trail.model = Some(model.to_string());
                }
                for block in content.into_iter().flatten() {
                    remember_command(block, &mut commands);
                }
            }
            Some("user") => {
                if let Some(result) = record.get("toolUseResult") {
                    edit(result, at, &mut trail);
                }
                for block in content.into_iter().flatten() {
                    shell_result(
                        block,
                        record.get("toolUseResult"),
                        &commands,
                        at,
                        &mut trail,
                    );
                }
            }
            _ => {}
        }
    }
    trail
}

fn identity(record: &Value) -> Option<String> {
    let session = text_at(record, "sessionId")?;
    if record.get("isSidechain").and_then(Value::as_bool) != Some(true) {
        return Some(session);
    }
    text_at(record, "agentId").map(|agent| format!("{session}:agent:{agent}"))
}

fn remember_command(block: &Value, commands: &mut HashMap<String, String>) {
    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
        return;
    }
    let (Some(id), Some(command)) = (
        block.get("id").and_then(Value::as_str),
        block.pointer("/input/command").and_then(Value::as_str),
    ) else {
        return;
    };
    commands.insert(id.to_string(), command.to_string());
}

fn edit(result: &Value, at: chrono::DateTime<chrono::Utc>, trail: &mut SessionTrail) {
    let Some(path) = result.get("filePath").and_then(Value::as_str) else {
        return;
    };
    let hunks = result.get("structuredPatch").and_then(Value::as_array);
    let mut ranges: Vec<LineRange> = hunks.into_iter().flatten().filter_map(hunk_range).collect();
    if ranges.is_empty() && result.get("type").and_then(Value::as_str) == Some("create") {
        ranges = whole_file(result.get("content").and_then(Value::as_str).unwrap_or(""));
    }
    if hunks.is_none() && ranges.is_empty() {
        // A read, not an edit: `Read` results carry a file path too.
        return;
    }
    trail.push(
        at,
        EventKind::Edit {
            path: path.to_string(),
            ranges,
        },
    );
}

fn hunk_range(hunk: &Value) -> Option<LineRange> {
    let start = u32::try_from(hunk.get("newStart")?.as_u64()?).ok()?;
    let lines = u32::try_from(hunk.get("newLines")?.as_u64()?).ok()?;
    if start == 0 || lines == 0 {
        return None;
    }
    Some(LineRange {
        start,
        end: start + lines - 1,
    })
}

fn shell_result(
    block: &Value,
    tool_use_result: Option<&Value>,
    commands: &HashMap<String, String>,
    at: chrono::DateTime<chrono::Utc>,
    trail: &mut SessionTrail,
) {
    if block.get("type").and_then(Value::as_str) != Some("tool_result")
        || block.get("is_error").and_then(Value::as_bool) == Some(true)
    {
        return;
    }
    let Some(command) = block
        .get("tool_use_id")
        .and_then(Value::as_str)
        .and_then(|id| commands.get(id))
    else {
        return;
    };
    let mut output = block_text(block.get("content"));
    if let Some(stdout) = tool_use_result
        .and_then(|r| r.get("stdout"))
        .and_then(Value::as_str)
    {
        output.push('\n');
        output.push_str(stdout);
    }
    if commits(command) {
        let mut seen: Vec<String> = Vec::new();
        for sha in printed_commits(&output) {
            if !seen.contains(&sha) {
                seen.push(sha.clone());
                trail.push(at, EventKind::Commit { sha });
            }
        }
    }
    if opens_review(command) {
        for url in printed_reviews(&output) {
            trail.push(at, EventKind::PullRequest { url });
        }
    }
}

/// The text of a tool result: a string, or an array of text blocks.
fn block_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn text_at(record: &Value, key: &str) -> Option<String> {
    record
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}
