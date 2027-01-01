//! The Agent Trace record, version 0.1.0 of the open specification at
//! <https://agent-trace.dev> (RFC, January 2026, CC BY 4.0).
//!
//! Every object keeps the keys it does not know in `extra`, so a record read
//! from another tool is written back unchanged. The specification's schema
//! says `version` has two parts while its own examples use three, so both are
//! accepted.

use crate::error::TraceError;
use chrono::DateTime;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::OnceLock;

/// The specification version this crate writes.
pub const SPEC_VERSION: &str = "0.1.0";

/// The MIME type the specification registers for one record.
pub const MIME_TYPE: &str = "application/vnd.agent-trace.record+json";

/// The longest `model_id` the schema allows.
const MAX_MODEL_ID: usize = 250;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TraceRecord {
    pub version: String,
    pub id: String,
    pub timestamp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vcs: Option<Vcs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<Tool>,
    pub files: Vec<TraceFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VcsType {
    Git,
    Jj,
    Hg,
    Svn,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Vcs {
    #[serde(rename = "type")]
    pub kind: VcsType,
    pub revision: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Tool {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TraceFile {
    pub path: String,
    pub conversations: Vec<Conversation>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContributorType {
    Human,
    Ai,
    Mixed,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Contributor {
    #[serde(rename = "type")]
    pub kind: ContributorType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Conversation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contributor: Option<Contributor>,
    pub ranges: Vec<Range>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub related: Option<Vec<Related>>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Range {
    pub start_line: u32,
    pub end_line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contributor: Option<Contributor>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Related {
    #[serde(rename = "type")]
    pub kind: String,
    pub url: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl TraceRecord {
    /// Read one record and check it against the specification.
    pub fn parse(text: &str) -> Result<Self, TraceError> {
        let record: Self = serde_json::from_str(text)?;
        record.validate()?;
        Ok(record)
    }

    /// The record as compact JSON, the form stored in a git note.
    pub fn to_json(&self) -> Result<String, TraceError> {
        Ok(serde_json::to_string(self)?)
    }

    /// The git commit this record describes, when it names one.
    #[must_use]
    pub fn git_revision(&self) -> Option<&str> {
        self.vcs
            .as_ref()
            .filter(|vcs| vcs.kind == VcsType::Git)
            .map(|vcs| vcs.revision.as_str())
    }

    /// Check what serde cannot: formats, bounds and the order of a range.
    pub fn validate(&self) -> Result<(), TraceError> {
        if !version_pattern().is_match(&self.version) {
            return Err(TraceError::invalid("version", &self.version));
        }
        if uuid::Uuid::parse_str(&self.id).is_err() {
            return Err(TraceError::invalid("id", &self.id));
        }
        if DateTime::parse_from_rfc3339(&self.timestamp).is_err() {
            return Err(TraceError::invalid("timestamp", &self.timestamp));
        }
        if let Some(revision) = self.git_revision()
            && !is_full_sha(revision)
        {
            return Err(TraceError::invalid("vcs.revision", revision));
        }
        for file in &self.files {
            if file.path.is_empty() || file.path.starts_with('/') {
                return Err(TraceError::invalid("files.path", &file.path));
            }
            for conversation in &file.conversations {
                check_contributor(conversation.contributor.as_ref())?;
                for range in &conversation.ranges {
                    check_range(range)?;
                }
            }
        }
        Ok(())
    }
}

/// Read every record in a note or file: one object, an array, or JSON lines.
pub fn parse_records(text: &str) -> Result<Vec<TraceRecord>, TraceError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        let items = match value {
            Value::Array(items) => items,
            other => vec![other],
        };
        return items.into_iter().map(from_value).collect();
    }
    trimmed
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(TraceRecord::parse)
        .collect()
}

fn from_value(value: Value) -> Result<TraceRecord, TraceError> {
    let record: TraceRecord = serde_json::from_value(value)?;
    record.validate()?;
    Ok(record)
}

fn check_contributor(contributor: Option<&Contributor>) -> Result<(), TraceError> {
    match contributor.and_then(|c| c.model_id.as_deref()) {
        Some(model) if model.chars().count() > MAX_MODEL_ID => {
            Err(TraceError::invalid("contributor.model_id", model))
        }
        _ => Ok(()),
    }
}

fn check_range(range: &Range) -> Result<(), TraceError> {
    if range.start_line == 0 || range.end_line < range.start_line {
        let shown = format!("{}-{}", range.start_line, range.end_line);
        return Err(TraceError::invalid("range", &shown));
    }
    check_contributor(range.contributor.as_ref())
}

/// A full 40-character lowercase or uppercase hex commit id.
#[must_use]
pub fn is_full_sha(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

fn version_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[0-9]+\.[0-9]+(\.[0-9]+)?$").expect("static pattern"))
}
