//! Finding the archive an address names.
//!
//! People type a server the way they would into a browser: `memoar.example`,
//! `https://memoar.example`, or the API's own `https://memoar.example/v1`.
//! This turns what they typed into the addresses worth asking, then asks each
//! for its public `GET /capabilities`, which every archive answers without a
//! sign-in. The first that answers as a memoar archive is the endpoint.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::api::ApiClient;
use crate::error::AppError;

/// How long one address gets to answer. A person is waiting on this.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// An archive that answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveProbe {
    /// The API address to sign in to, ending in `/v1`.
    pub endpoint: String,
    /// The contract the archive speaks, which is its release version.
    pub contract_version: String,
}

/// Whether `host` is this computer, which is served over plain HTTP.
fn local(typed: &str) -> bool {
    if typed.starts_with("[::1]") {
        return true;
    }
    let host = typed.split(['/', ':']).next().unwrap_or_default();
    host == "localhost" || host.starts_with("127.")
}

/// The addresses worth asking for what was typed, most likely first.
///
/// # Errors
/// When nothing was typed, or the scheme is not HTTP.
pub fn endpoint_candidates(typed: &str) -> Result<Vec<String>, AppError> {
    let typed = typed.trim().trim_end_matches('/');
    if typed.is_empty() {
        return Err(AppError::usage("enter the server's address"));
    }
    let with_scheme = if typed.contains("://") {
        if !(typed.starts_with("http://") || typed.starts_with("https://")) {
            return Err(AppError::usage(
                "the address must start with http:// or https://",
            ));
        }
        typed.to_owned()
    } else if local(typed) {
        format!("http://{typed}")
    } else {
        format!("https://{typed}")
    };
    if with_scheme.ends_with("/v1") {
        return Ok(vec![with_scheme]);
    }
    Ok(vec![format!("{with_scheme}/v1"), with_scheme])
}

/// Asks each candidate for `/capabilities` and returns the first archive.
///
/// # Errors
/// When no candidate answers as a memoar archive.
pub fn probe_archive(typed: &str) -> Result<ArchiveProbe, AppError> {
    let candidates = endpoint_candidates(typed)?;
    let mut last = None;
    for endpoint in &candidates {
        let api = ApiClient::with_timeouts(endpoint, None, PROBE_TIMEOUT, PROBE_TIMEOUT);
        match api.get("/capabilities") {
            Ok(body) => {
                if let Some(version) = body.get("contractVersion").and_then(Value::as_str) {
                    return Ok(ArchiveProbe {
                        endpoint: endpoint.clone(),
                        contract_version: version.to_owned(),
                    });
                }
            }
            Err(error) => last = Some(error),
        }
    }
    let shown = candidates.first().cloned().unwrap_or_default();
    let mut error = AppError::network(format!("no memoar archive answers at {shown}"));
    error.hint = last.map_or_else(
        || "The server answered, but not as a memoar archive. Check the address.".to_owned(),
        |last| format!("Check the address. The last attempt said: {}", last.message),
    );
    Err(error)
}
