//! `memoar-account-sync` for the browser extension.
//!
//! The extension's JavaScript drives a [`Pass`] the way the desktop app
//! drives the same machine: `next(now)` answers one action as JSON, the
//! extension performs it, and one of the `feed` methods hands back the answer.
//! Bytes travel separately from the JSON: `takePayload` after a `store` or
//! `storeFile` action.

pub mod convert;

use memoar_account_sync::machine::{Action, Finished, Machine, Reply};
use memoar_account_sync::mask;
use memoar_account_sync::pacing::Jitter;
use memoar_account_sync::service::{Response, TransportError};
use memoar_account_sync::state::SyncState;
use wasm_bindgen::prelude::*;

fn error(message: impl std::fmt::Display) -> JsError {
    JsError::new(&message.to_string())
}

/// One pass over one service.
#[wasm_bindgen]
pub struct Pass {
    machine: Option<Machine<'static>>,
    finished: Option<Finished>,
    payload: Vec<u8>,
}

#[wasm_bindgen]
impl Pass {
    /// A pass over `service` from the kept state (JSON, empty for none), at
    /// `now` in epoch milliseconds, with a jitter seed and optional limits.
    ///
    /// # Errors
    /// For an unknown service or a state that does not parse.
    #[wasm_bindgen(constructor)]
    pub fn new(
        service: &str,
        state: &str,
        now: f64,
        seed: f64,
        limits: Option<String>,
    ) -> Result<Pass, JsError> {
        let service =
            convert::service(service).ok_or_else(|| error(format!("unknown service {service}")))?;
        let state: SyncState = if state.trim().is_empty() {
            SyncState::default()
        } else {
            serde_json::from_str(state).map_err(|why| error(format!("state: {why}")))?
        };
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let jitter = Jitter::seeded(seed as u64);
        let limits = convert::limits(limits.as_deref());
        let machine = Machine::new(service, state, limits, jitter, convert::instant(now));
        Ok(Self {
            machine: Some(machine),
            finished: None,
            payload: Vec::new(),
        })
    }

    /// The next action as JSON.
    pub fn next(&mut self, now: f64) -> String {
        let Some(machine) = self.machine.as_mut() else {
            return r#"{"kind":"done"}"#.to_owned();
        };
        let action = machine.next(convert::instant(now));
        if action == Action::Done {
            self.finished = self.machine.take().and_then(Machine::finish);
        }
        let (json, payload) = convert::action(action);
        self.payload = payload;
        json.to_string()
    }

    /// The bytes the last `store` or `storeFile` action carries.
    #[wasm_bindgen(js_name = takePayload)]
    pub fn take_payload(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.payload)
    }

    #[wasm_bindgen(js_name = feedResponse)]
    pub fn feed_response(
        &mut self,
        status: u16,
        body: String,
        retry_after: Option<f64>,
        content_type: Option<String>,
    ) {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let retry_after = retry_after
            .filter(|seconds| *seconds > 0.0)
            .map(|seconds| seconds.ceil() as u64);
        self.feed(Reply::Response(Ok(Response {
            status,
            body,
            retry_after,
            content_type,
        })));
    }

    /// The request could not be made at all.
    #[wasm_bindgen(js_name = feedFailure)]
    pub fn feed_failure(&mut self, reason: String) {
        self.feed(Reply::Response(Err(TransportError::NotReady(reason))));
    }

    /// Whether the conversation or file was kept: `undefined`, or why not.
    #[wasm_bindgen(js_name = feedKept)]
    pub fn feed_kept(&mut self, failure: Option<String>) {
        self.feed(Reply::Kept(failure.map_or(Ok(()), Err)));
    }

    #[wasm_bindgen(js_name = feedStored)]
    pub fn feed_stored(&mut self, bytes: Option<Vec<u8>>) {
        self.feed(Reply::Stored(bytes));
    }

    #[wasm_bindgen(js_name = feedSaved)]
    pub fn feed_saved(&mut self) {
        self.feed(Reply::Saved);
    }

    fn feed(&mut self, reply: Reply) {
        if let Some(machine) = self.machine.as_mut() {
            machine.feed(reply);
        }
    }

    /// After `done`: `{state, outcome}` as JSON.
    ///
    /// # Errors
    /// Before the pass is done.
    pub fn result(&self) -> Result<String, JsError> {
        let finished = self
            .finished
            .as_ref()
            .ok_or_else(|| error("the pass is not done"))?;
        Ok(serde_json::json!({ "state": finished.state, "outcome": finished.outcome }).to_string())
    }
}

/// The services the extension offers, as JSON.
#[wasm_bindgen]
#[must_use]
pub fn services() -> String {
    convert::services().to_string()
}

/// Masks an artifact before upload with the capture agent's rules.
///
/// # Errors
/// For masks that do not parse, and for bytes that cannot be masked safely.
#[wasm_bindgen]
pub fn redact(bytes: &[u8], masks: &str) -> Result<Vec<u8>, JsError> {
    let config = convert::masks(masks).map_err(error)?;
    mask::mask_artifact(bytes, config)
        .map(|masked| masked.bytes)
        .map_err(error)
}

#[wasm_bindgen(js_name = isTextMedia)]
#[must_use]
pub fn is_text_media(content_type: Option<String>) -> bool {
    mask::is_text_media(content_type.as_deref())
}

/// Whether what a service queued may be uploaded: switched on and not paused.
/// An empty state is a service never switched on.
///
/// # Errors
/// For a state that does not parse.
#[wasm_bindgen(js_name = uploadsAllowed)]
pub fn uploads_allowed(state: &str) -> Result<bool, JsError> {
    if state.trim().is_empty() {
        return Ok(false);
    }
    let state: SyncState = serde_json::from_str(state).map_err(error)?;
    Ok(state.accepts_uploads())
}

/// Whether a scheduled pass should run for this state now.
///
/// # Errors
/// For a state that does not parse.
#[wasm_bindgen]
pub fn scheduled(state: &str, now: f64) -> Result<bool, JsError> {
    let state: SyncState = serde_json::from_str(state).map_err(error)?;
    Ok(memoar_account_sync::state::scheduled(
        &state,
        convert::instant(now),
    ))
}
