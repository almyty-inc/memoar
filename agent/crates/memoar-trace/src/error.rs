//! Errors of the trace crate. Messages name fields and commands, never the
//! values or file contents behind them, so they are safe to log.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum TraceError {
    #[error("the trace record is not valid JSON for the schema: {0}")]
    Json(#[from] serde_json::Error),
    #[error("the trace record has an invalid `{field}`")]
    Invalid { field: &'static str },
    #[error("git {command} failed: {reason}")]
    Git { command: String, reason: String },
    #[error("could not start git: {0}")]
    Spawn(#[from] std::io::Error),
}

impl TraceError {
    /// The value is dropped on purpose: it can be a path or a model name from
    /// someone else's record, and errors end up in logs.
    pub(crate) fn invalid(field: &'static str, _value: &str) -> Self {
        Self::Invalid { field }
    }
}
