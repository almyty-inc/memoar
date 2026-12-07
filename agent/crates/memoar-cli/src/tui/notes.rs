//! Notes and summaries on a session, read from `GET /annotations`.
//!
//! The transcript draws them in a section above the turns, each with who
//! wrote it: a person, an API key, or an agent over MCP. A note written before
//! the archive recorded authors says so rather than guessing.

use chrono::{DateTime, Local};
use serde_json::Value;

/// Where the worker puts the session's annotations on the first transcript
/// chunk. The archive's chunk has no field of this name.
pub(crate) const NOTES_KEY: &str = "memoarNotes";

/// The keys a note keeps its words under, in the order the server reads them.
const TEXT_KEYS: [&str; 5] = ["markdown", "text", "summary", "body", "note"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Note {
    pub(crate) summary: bool,
    pub(crate) text: String,
    pub(crate) topic: Option<String>,
    pub(crate) author: String,
    pub(crate) turn_id: Option<String>,
    pub(crate) created_at: Option<String>,
}

impl Note {
    pub(crate) fn from_value(value: &Value) -> Option<Self> {
        let kind = value.get("kind").and_then(Value::as_str)?;
        if kind != "note" && kind != "summary" {
            return None;
        }
        let body = value.get("value")?;
        let text = TEXT_KEYS
            .iter()
            .filter_map(|key| body.get(*key).and_then(Value::as_str))
            .find(|text| !text.trim().is_empty())?
            .to_owned();
        Some(Self {
            summary: kind == "summary",
            text,
            topic: body
                .get("topic")
                .and_then(Value::as_str)
                .filter(|topic| !topic.trim().is_empty())
                .map(str::to_owned),
            author: author_label(value.get("author")),
            turn_id: value
                .get("turnId")
                .and_then(Value::as_str)
                .map(str::to_owned),
            created_at: value
                .get("createdAt")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }

    pub(crate) fn kind_label(&self) -> &'static str {
        if self.summary { "Summary" } else { "Note" }
    }

    /// "2026-09-02 10:00" in local time, or nothing when the time is unreadable.
    pub(crate) fn when(&self) -> String {
        self.created_at
            .as_deref()
            .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
            .map(|at| {
                at.with_timezone(&Local)
                    .format("%Y-%m-%d %H:%M")
                    .to_string()
            })
            .unwrap_or_default()
    }
}

/// Who wrote it, the way the web app says it.
pub(crate) fn author_label(author: Option<&Value>) -> String {
    let Some(author) = author.filter(|author| author.is_object()) else {
        return "Unknown author".to_owned();
    };
    let name = author
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    match author.get("kind").and_then(Value::as_str) {
        Some("api_key") if name.is_empty() => "API key".to_owned(),
        Some("api_key") => format!("API key {name}"),
        Some("agent") if name.is_empty() => "Agent".to_owned(),
        Some("agent") => format!("{name} (agent)"),
        _ if name.is_empty() => "Person".to_owned(),
        _ => name.to_owned(),
    }
}

/// The notes in an `{ items }` page of annotations, oldest first.
pub(crate) fn notes(page: &Value) -> Vec<Note> {
    let mut found: Vec<Note> = page
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Note::from_value)
        .collect();
    found.sort_by(|left, right| left.created_at.cmp(&right.created_at));
    found
}
