//! Status handling and small readers every service adapter shares.

use serde_json::Value;

use super::{Request, Response, SyncError, Transport};
use std::time::Duration;
/// The response, when its status says it holds what was asked for.
///
/// # Errors
/// 401 as signed out, 403 and 429 as throttled, 5xx as unavailable.
pub fn checked(response: Response) -> Result<Response, SyncError> {
    match response.status {
        200..=299 => Ok(response),
        401 => Err(SyncError::SignedOut),
        403 | 429 => Err(SyncError::Throttled {
            retry_after: response.retry_after.map(Duration::from_secs),
        }),
        0 => Err(SyncError::Unavailable(
            "the request did not leave the web view".to_owned(),
        )),
        500..=599 => Err(SyncError::Unavailable(format!(
            "the service answered HTTP {}",
            response.status
        ))),
        status => Err(SyncError::Http(status)),
    }
}

/// Sends `request` and reads a JSON answer.
///
/// # Errors
/// As [`checked`], and [`SyncError::Shape`] when the body is not JSON.
pub fn send_json(transport: &mut dyn Transport, request: &Request) -> Result<Value, SyncError> {
    let response = checked(transport.send(request)?)?;
    serde_json::from_str(&response.body).map_err(|_| {
        SyncError::Shape(format!(
            "{} did not answer with JSON",
            path_of(&request.url)
        ))
    })
}

/// The path of a URL without its query, for messages: never the query, which
/// can carry ids.
#[must_use]
pub fn path_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let path = rest.find('/').map_or("/", |at| &rest[at..]);
    path.split('?').next().unwrap_or(path)
}

/// A string field, or a [`SyncError::Shape`] naming it.
///
/// # Errors
/// When the field is missing or not a string.
pub fn text_field<'a>(value: &'a Value, field: &str, what: &str) -> Result<&'a str, SyncError> {
    value
        .get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| SyncError::Shape(format!("{what} has no `{field}`")))
}

/// A stamp as text: services send strings or epoch numbers.
#[must_use]
pub fn stamp(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// Percent-encodes one URL path segment or query value.
#[must_use]
pub fn encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
