//! Sends the links `memoar commits` found to the archive, when it takes them
//! (`ingest.commitLinks` in `GET /capabilities`).
//!
//! Each link goes with its Agent Trace record. What is sent is commit ids,
//! repository-relative paths, line numbers, times and review URLs. A link
//! whose session the archive has not received yet comes back unresolved, and
//! the next upload sends it again.

use memoar_trace::{CommitLink, trace_for};
use serde_json::{Value, json};

use crate::api::ApiClient;
use crate::config::{RuntimePaths, authenticated_config};
use crate::credential::Credential;
use crate::error::AppError;
use crate::hold::refuse_if_paused;
use crate::machine::{issue_machine_token, machine_refusal};

/// The most links one request carries, as `CommitLinkUpload` allows.
const BATCH: usize = 500;
/// The limits the contract puts on one link.
const MAX_FILES: usize = 1_000;
const MAX_RANGES: usize = 1_000;
const MAX_PATH: usize = 4_096;
const MAX_REVIEWS: usize = 20;
const MAX_TRACE_BYTES: usize = 256 * 1024;

/// Whether an archive's capabilities document says it takes commit links.
#[must_use]
pub(crate) fn accepts_commit_links(capabilities: &Value) -> bool {
    capabilities
        .pointer("/ingest/commitLinks")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// One link as `CommitLinkUpload.links[]`, cut to the contract's limits.
/// A record that names another commit, or is too large, is left out and the
/// link goes without it.
pub(crate) fn wire_link(link: &CommitLink) -> Value {
    let mut link = link.clone();
    link.files.truncate(MAX_FILES);
    link.files
        .retain(|file| !file.path.is_empty() && file.path.len() <= MAX_PATH);
    for file in &mut link.files {
        file.ranges
            .retain(|r| r.start_line >= 1 && r.end_line >= r.start_line);
        file.ranges.truncate(MAX_RANGES);
    }
    link.pull_requests
        .retain(|url| url.starts_with("https://") || url.starts_with("http://"));
    link.pull_requests.truncate(MAX_REVIEWS);
    let trace = link.trace.take().or_else(|| trace_for(&link, None));
    link.trace = trace.filter(|record| {
        let same_commit = record
            .vcs
            .as_ref()
            .is_none_or(|vcs| vcs.revision.eq_ignore_ascii_case(&link.commit_sha));
        let size = serde_json::to_vec(record).map_or(usize::MAX, |bytes| bytes.len());
        same_commit && size <= MAX_TRACE_BYTES
    });
    serde_json::to_value(&link).unwrap_or(Value::Null)
}

/// Sends `links` and reports what the archive did with them.
///
/// A pause in Memoar Desktop holds this upload like every other one: it is
/// read before the machine token is minted and again before every batch, so
/// a pause that comes in between sends nothing more. Links not sent go with
/// the next upload.
pub(crate) fn upload(paths: &RuntimePaths, links: &[&CommitLink]) -> Result<Value, AppError> {
    refuse_if_paused(paths)?;
    let (config, token) = authenticated_config(paths)?;
    let api = ApiClient::new(&config.endpoint, Some(&token));
    if !accepts_commit_links(&api.get("/capabilities")?) {
        return Ok(json!({ "supported": false, "sent": 0, "accepted": 0, "unresolved": 0 }));
    }
    refuse_if_paused(paths)?;
    let (machine_token, _) = issue_machine_token(&api, &config.machine_id)
        .map_err(|error| machine_refusal(&api, &config.machine_id, error))?;
    let machine_api = ApiClient::new(&config.endpoint, Some(&Credential::Bearer(machine_token)));
    let (mut accepted, mut unresolved) = (0_u64, 0_usize);
    for batch in links.chunks(BATCH) {
        let body = json!({ "links": batch.iter().map(|link| wire_link(link)).collect::<Vec<_>>() });
        refuse_if_paused(paths)?;
        let answer = machine_api.post("/ingest/commit-links", &body)?;
        accepted += answer.get("accepted").and_then(Value::as_u64).unwrap_or(0);
        unresolved += answer
            .get("unresolved")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
    }
    Ok(json!({
        "supported": true,
        "sent": links.len(),
        "accepted": accepted,
        "unresolved": unresolved,
    }))
}
