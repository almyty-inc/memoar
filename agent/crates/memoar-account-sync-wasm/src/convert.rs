//! Between the engine's types and the JSON the extension's JavaScript reads.
//! Plain Rust, so the native tests cover it.

use std::time::Duration;

use chrono::{DateTime, Utc};
use memoar_account_sync::machine::Action;
use memoar_account_sync::pacing::Limits;
use memoar_account_sync::redaction::RedactionConfig;
use memoar_account_sync::service::{Method, Request, Service};
use memoar_account_sync::{header_kind, verified_services};
use serde_json::{Value, json};

/// An instant from JavaScript's milliseconds since the epoch.
#[must_use]
pub fn instant(ms: f64) -> DateTime<Utc> {
    #[allow(clippy::cast_possible_truncation)]
    DateTime::from_timestamp_millis(ms as i64).unwrap_or(DateTime::<Utc>::MIN_UTC)
}

#[must_use]
pub fn service(id: &str) -> Option<&'static dyn Service> {
    verified_services()
        .iter()
        .copied()
        .find(|service| service.info().id == id)
}

/// The services the extension offers, with the facts the popup shows.
#[must_use]
pub fn services() -> Value {
    Value::Array(
        verified_services()
            .iter()
            .map(|service| {
                let info = service.info();
                json!({
                    "id": info.id, "name": info.name, "source": info.source,
                    "fileSource": info.file_source, "home": info.home,
                    "signIn": info.sign_in, "verified": info.verified,
                })
            })
            .collect(),
    )
}

/// A request as the extension's transport sends it. A header script becomes
/// the kind of header it computes, which the extension runs its own copy of,
/// since an extension may not evaluate script text.
#[must_use]
pub fn request(request: &Request) -> Value {
    let (method, body, content_type) = match &request.method {
        Method::Get => ("GET", None, None),
        Method::Post { body, content_type } => ("POST", Some(body.as_str()), Some(*content_type)),
    };
    json!({
        "url": request.url, "method": method, "body": body, "contentType": content_type,
        "headers": request.headers.map(|script| header_kind(script).unwrap_or("unknown")),
        "form": request.form.is_some(), "binary": request.binary, "anonymous": request.anonymous,
    })
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// An action as JSON, and the bytes it carries, handed over separately.
#[must_use]
pub fn action(action: Action) -> (Value, Vec<u8>) {
    match action {
        Action::Fetch(fetch) => (
            json!({ "kind": "fetch", "request": request(&fetch) }),
            Vec::new(),
        ),
        Action::Wait(pause) => (json!({ "kind": "wait", "ms": millis(pause) }), Vec::new()),
        Action::Store { summary, bytes } => (json!({ "kind": "store", "summary": summary }), bytes),
        Action::StoreFile {
            file,
            bytes,
            content_type,
        } => (
            json!({ "kind": "storeFile", "file": file, "contentType": content_type }),
            bytes,
        ),
        Action::Stored { id } => (json!({ "kind": "stored", "id": id }), Vec::new()),
        Action::Checkpoint(state) => (json!({ "kind": "checkpoint", "state": *state }), Vec::new()),
        Action::Done => (json!({ "kind": "done" }), Vec::new()),
    }
}

/// The masks, from the extension's settings: `{secrets, emailAddresses, homePaths}`.
///
/// # Errors
/// When the JSON does not have that shape.
pub fn masks(text: &str) -> Result<RedactionConfig, String> {
    serde_json::from_str(text).map_err(|error| format!("masks: {error}"))
}

/// Limits for tests: the defaults with `dailyCap`, `pageCap` and delays in
/// milliseconds overridden where given.
#[must_use]
pub fn limits(text: Option<&str>) -> Limits {
    let mut limits = Limits::default();
    let Some(Ok(value)) = text.map(serde_json::from_str::<Value>) else {
        return limits;
    };
    let number = |key: &str| value.get(key).and_then(Value::as_u64);
    if let Some(cap) = number("dailyCap").and_then(|cap| u32::try_from(cap).ok()) {
        limits.daily_cap = cap;
    }
    if let Some(cap) = number("pageCap").and_then(|cap| u32::try_from(cap).ok()) {
        limits.page_cap = cap;
    }
    if let Some(ms) = number("minDelayMs") {
        limits.min_delay = Duration::from_millis(ms);
    }
    if let Some(ms) = number("maxDelayMs") {
        limits.max_delay = Duration::from_millis(ms);
    }
    limits
}

#[cfg(test)]
#[path = "convert_tests.rs"]
mod tests;
