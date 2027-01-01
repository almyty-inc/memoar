//! Agent Trace records for the links Memoar finds.
//!
//! One record per session and commit. Its id is derived from the session and
//! the commit, so finding the same link twice gives the same record. The
//! conversation URL is `memoar://session/<tool>/<native session id>`, which a
//! Memoar server resolves for anyone allowed to see the session and which
//! says nothing to anyone else.

use crate::link::CommitLink;
use crate::record::{
    Contributor, ContributorType, Conversation, Range, SPEC_VERSION, Tool, TraceFile, TraceRecord,
    Vcs, VcsType,
};
use serde_json::{Map, Value, json};

/// The `tool.name` of records Memoar writes.
pub const TOOL_NAME: &str = "memoar";

/// The reverse-domain key of Memoar's entry in `metadata`, per section 7.2.
pub const METADATA_KEY: &str = "dev.memoar";

const SESSION_SCHEME: &str = "memoar://session/";

/// The record for one link, or `None` when the link names no commit.
#[must_use]
pub fn trace_for(link: &CommitLink, model: Option<&str>) -> Option<TraceRecord> {
    if !crate::record::is_full_sha(&link.commit_sha) {
        return None;
    }
    let url = session_uri(&link.tool, &link.native_session_id);
    let contributor = Contributor {
        kind: ContributorType::Ai,
        model_id: model.map(models_dev_id),
        extra: Map::new(),
    };
    let files = link
        .files
        .iter()
        .map(|file| TraceFile {
            path: file.path.clone(),
            conversations: vec![Conversation {
                url: Some(url.clone()),
                contributor: Some(contributor.clone()),
                ranges: file
                    .ranges
                    .iter()
                    .map(|r| Range {
                        start_line: r.start_line,
                        end_line: r.end_line,
                        content_hash: None,
                        contributor: None,
                        extra: Map::new(),
                    })
                    .collect(),
                related: None,
                extra: Map::new(),
            }],
            extra: Map::new(),
        })
        .collect();
    let mut ours = json!({
        "tool": link.tool,
        "nativeSessionId": link.native_session_id,
        "origin": link.origin,
    });
    if let (Some(from), Some(to)) = (link.turns_from, link.turns_to) {
        ours["turnsFrom"] = json!(from.to_rfc3339());
        ours["turnsTo"] = json!(to.to_rfc3339());
    }
    let mut metadata = Map::new();
    metadata.insert(METADATA_KEY.to_string(), ours);
    Some(TraceRecord {
        version: SPEC_VERSION.to_string(),
        id: record_id(link).to_string(),
        timestamp: link.committed_at.to_rfc3339(),
        vcs: Some(Vcs {
            kind: VcsType::Git,
            revision: link.commit_sha.to_ascii_lowercase(),
            extra: Map::new(),
        }),
        tool: Some(Tool {
            name: Some(TOOL_NAME.to_string()),
            version: Some(env!("CARGO_PKG_VERSION").to_string()),
            extra: Map::new(),
        }),
        files,
        metadata: Some(metadata),
        extra: Map::new(),
    })
}

/// The conversation URL of a session.
#[must_use]
pub fn session_uri(tool: &str, native_session_id: &str) -> String {
    format!("{SESSION_SCHEME}{tool}/{native_session_id}")
}

/// The session a conversation URL names, if it is one of Memoar's.
#[must_use]
pub fn session_of_uri(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix(SESSION_SCHEME)?;
    let (tool, native) = rest.split_once('/')?;
    (!tool.is_empty() && !native.is_empty()).then(|| (tool.to_string(), native.to_string()))
}

/// Whether Memoar wrote the record.
#[must_use]
pub fn is_ours(record: &TraceRecord) -> bool {
    record
        .tool
        .as_ref()
        .and_then(|t| t.name.as_deref())
        .is_some_and(|name| name == TOOL_NAME)
}

/// A model name in the models.dev form `provider/model`, section 6.7. Names
/// that already carry a provider, or whose provider is not obvious, are kept.
#[must_use]
pub fn models_dev_id(model: &str) -> String {
    if model.contains('/') {
        return model.to_string();
    }
    let provider = if model.starts_with("claude") {
        Some("anthropic")
    } else if model.starts_with("gpt") || model.starts_with("codex") || is_o_series(model) {
        Some("openai")
    } else if model.starts_with("gemini") {
        Some("google")
    } else {
        None
    };
    match provider {
        Some(provider) => format!("{provider}/{model}"),
        None => model.to_string(),
    }
}

fn is_o_series(model: &str) -> bool {
    let mut chars = model.chars();
    chars.next() == Some('o') && chars.next().is_some_and(|c| c.is_ascii_digit())
}

fn record_id(link: &CommitLink) -> uuid::Uuid {
    let name = format!(
        "memoar:{}:{}:{}",
        link.tool,
        link.native_session_id,
        link.commit_sha.to_ascii_lowercase()
    );
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, name.as_bytes())
}

/// The value Memoar keeps under `metadata["dev.memoar"]`, if present.
#[must_use]
pub fn our_metadata(record: &TraceRecord) -> Option<&Value> {
    record.metadata.as_ref()?.get(METADATA_KEY)
}
