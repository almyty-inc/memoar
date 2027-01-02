//! The HTTP transport: its credential, its timeouts, and its error reporting.

use chrono::{DateTime, Utc};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::capabilities::IngestCapabilities;
use crate::error::DaemonError;
use crate::hold::HoldCheck;
use crate::manifest::{IngestManifest, IngestReceipt, SyncTransport};
use crate::patient::send_patiently;
use crate::queue::QueuedArtifact;
use crate::wire::UploadBody;

mod gate;
mod ingest;
/// The machine token the transport is currently using, and when it dies.
struct Credential {
    token: String,
    expires_at: Option<DateTime<Utc>>,
}

/// Mints a fresh machine token. Supplied by the caller, because minting needs
/// the account credential and that lives a layer up.
pub type TokenMinter = Box<dyn Fn() -> Result<(String, Option<String>), DaemonError> + Send + Sync>;

/// How much life a machine token must have left before a request will use it.
///
/// The server validates the bearer once the body has arrived, so a large
/// transcript pushed on a token minted at the start of a batch was
/// authenticated against a credential that had already expired — twenty-six
/// artifacts in a real drain died on
/// `401 Valid bearer, machine, or API-key credentials are required`, having
/// uploaded every byte first.
///
/// Re-minting before each request fixed the batch case, but the margin was 300
/// seconds against an `UPLOAD_TIMEOUT` of 1800, so a request could still begin
/// with 301 seconds of credential and then run for half an hour. The ceiling is
/// 256 MiB and the timeout was raised to 30 minutes precisely because uploads
/// that long are ordinary; every one of them past the fifth minute uploaded in
/// full and was refused at the end. The 30-minute timeout and the 300-second
/// margin described two different beliefs about how long an upload may take.
///
/// So the margin is the timeout: a request may only start on a credential that
/// outlives the request's own deadline. That makes the token lifetime a real
/// constraint rather than a hope — it has to exceed this, or a freshly minted
/// token is born unusable and the transport mints for ever. `machine token
/// lifetime covers the upload window` in the archive holds the other end.
const CREDENTIAL_MARGIN: Duration = UPLOAD_TIMEOUT;

pub struct HttpTransport {
    client: Client,
    endpoint: String,
    credential: Mutex<Credential>,
    mint: Option<TokenMinter>,
    /// How a wait for a rate limit is spent. A field so a test can skip it.
    pause: Arc<dyn Fn(Duration) + Send + Sync>,
    /// The upload hold, asked right before every request goes out.
    hold: Option<Box<HoldCheck>>,
}

/// The largest artifact the archive accepts, mirroring `MEMOAR_MAX_ARTIFACT_BYTES`
/// on the API and `proxy-body-size` on the ingress.
pub const MAX_ARTIFACT_BYTES: u64 = 256 * 1024 * 1024;

/// The slowest uplink an upload is still expected to finish on: 2 Mbit/s.
/// Below this the agent is entitled to give up; at or above it, a timeout that
/// fires is a bug in the timeout, not a slow network.
pub const SLOWEST_TOLERATED_UPLOAD_BYTES_PER_SEC: u64 = 256 * 1024;

/// How long a single artifact upload may take.
///
/// This is not a free parameter: it has to cover `MAX_ARTIFACT_BYTES` at
/// `SLOWEST_TOLERATED_UPLOAD_BYTES_PER_SEC`, and a test holds it to that. The
/// reqwest default of 30 seconds did not, so every transcript over roughly
/// 30 MB failed on a deadline it could never meet and retried forever.
pub const UPLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// A dead host should not cost a whole upload budget to discover.
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

impl HttpTransport {
    #[must_use]
    pub fn new(endpoint: impl Into<String>, machine_token: impl Into<String>) -> Self {
        Self::with_minter(endpoint, machine_token, None, None)
    }

    /// A transport that can replace its own machine token when the one it holds
    /// is close to expiry.
    #[must_use]
    pub fn with_minter(
        endpoint: impl Into<String>,
        machine_token: impl Into<String>,
        expires_at: Option<&str>,
        mint: Option<TokenMinter>,
    ) -> Self {
        Self {
            // `Client::new()` is a 30-second cap on the whole request, which is
            // the wrong shape for this: the payload is a transcript, and every
            // artifact that takes longer than 30 seconds to push fails, retries,
            // and fails again. Seven sessions between 26 MB and 116 MB retried
            // twenty times against a deadline none of them could ever meet.
            //
            // So: fail fast when the host is unreachable, and then let the body
            // take as long as a 256 MB ceiling needs on a domestic uplink. The
            // outer bound still exists so a stalled socket cannot hang a sync
            // forever.
            client: Client::builder()
                .connect_timeout(CONNECT_TIMEOUT)
                .timeout(UPLOAD_TIMEOUT)
                .tcp_keepalive(Duration::from_secs(30))
                .build()
                .expect("static HTTP client configuration must be valid"),
            endpoint: endpoint.into().trim_end_matches('/').to_owned(),
            credential: Mutex::new(Credential {
                token: machine_token.into(),
                expires_at: expires_at.and_then(parse_expiry),
            }),
            mint,
            pause: Arc::new(std::thread::sleep),
            hold: None,
        }
    }

    /// The same transport, recording rate-limit waits instead of sleeping.
    #[cfg(test)]
    pub(crate) fn without_pauses(self) -> Self {
        self.with_wait(|_| {})
    }

    /// The same transport, spending each rate-limit wait in `wait`.
    #[cfg(test)]
    pub(crate) fn with_wait(mut self, wait: impl Fn(Duration) + Send + Sync + 'static) -> Self {
        self.pause = Arc::new(wait);
        self
    }
    /// The token to start a request with, re-minted if the one held is within
    /// `CREDENTIAL_MARGIN` of expiry.
    ///
    /// A transport with no minter keeps whatever it was given: that is the
    /// single-shot case, and failing here would turn a working call into an
    /// error over a token that may well still be good.
    pub(crate) fn usable_token(&self) -> Result<String, DaemonError> {
        let mut credential = self
            .credential
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(mint) = self.mint.as_ref() else {
            return Ok(credential.token.clone());
        };
        if let Some(expires_at) = credential.expires_at {
            let remaining = expires_at.signed_duration_since(Utc::now());
            if remaining
                > chrono::Duration::from_std(CREDENTIAL_MARGIN).unwrap_or(chrono::Duration::zero())
            {
                return Ok(credential.token.clone());
            }
        }
        let (token, expires_at) = mint()?;
        credential.token = token.clone();
        credential.expires_at = expires_at.as_deref().and_then(parse_expiry);
        Ok(token)
    }

    /// Posts JSON to a path under the endpoint and refuses anything but success.
    /// Only a pause of everything holds it.
    pub(crate) fn post_json<B: Serialize>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<reqwest::blocking::Response, DaemonError> {
        let request = self
            .client
            .post(format!("{}{path}", self.endpoint))
            .json(body);
        self.send(request, &[])
    }

    /// Authorizes, sends, waits out a rate limit, and refuses anything but
    /// success. Held when the hold blocks everything or any of `sources`.
    ///
    /// The hold is asked before the credential, so a held request mints
    /// nothing, and again right before every send, after the credential and
    /// after each rate-limit wait. A pause that comes while a token is minted
    /// or while a `Retry-After` runs out is seen before the bytes go.
    fn send(
        &self,
        request: reqwest::blocking::RequestBuilder,
        sources: &[&str],
    ) -> Result<reqwest::blocking::Response, DaemonError> {
        self.clear(sources)?;
        let request = request.bearer_auth(self.usable_token()?);
        let response = send_patiently(request, &*self.pause, &|| self.clear(sources))?;
        require_success(response)
    }
}

/// An RFC 3339 instant, or nothing. An expiry the agent cannot read is treated
/// as no expiry rather than as an immediate one: guessing "expired" would
/// re-mint on every single request.
fn parse_expiry(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|parsed| parsed.with_timezone(&Utc))
}

impl SyncTransport for HttpTransport {
    fn missing(&self, machine_id: &str, hashes: &[String]) -> Result<HashSet<String>, DaemonError> {
        let request = self
            .client
            .post(format!("{}/ingest/delta", self.endpoint))
            .json(&serde_json::json!({ "machineId": machine_id, "hashes": hashes }));
        let response = self.send(request, &[])?;
        #[derive(Deserialize)]
        struct Delta {
            missing: Vec<String>,
        }
        response
            .json::<Delta>()
            .map(|delta| delta.missing.into_iter().collect())
            .map_err(|error| DaemonError::Protocol(error.to_string()))
    }

    fn upload(&self, artifact: &QueuedArtifact, bytes: Vec<u8>) -> Result<(), DaemonError> {
        self.upload_body(artifact, UploadBody::plain(bytes))
    }

    fn ingest_capabilities(&self) -> IngestCapabilities {
        self.fetch_capabilities()
    }

    fn upload_body(&self, artifact: &QueuedArtifact, body: UploadBody) -> Result<(), DaemonError> {
        let request = self.artifact_request(artifact, body, &ingest::file_headers(artifact));
        self.send(request, &[artifact.source.as_str()]).map(|_| ())
    }

    fn submit_manifest(&self, manifest: &IngestManifest) -> Result<IngestReceipt, DaemonError> {
        self.submit_manifest_from(manifest, &[])
    }

    fn submit_manifest_from(
        &self,
        manifest: &IngestManifest,
        sources: &[&str],
    ) -> Result<IngestReceipt, DaemonError> {
        let request = self
            .client
            .post(format!("{}/ingest/manifests", self.endpoint))
            .json(manifest);
        self.send(request, sources)?
            .json::<IngestReceipt>()
            .map_err(|error| DaemonError::Protocol(error.to_string()))
    }
}

/// A transport failure the operator can act on.
///
/// `reqwest::Error` renders as "error sending request for url (...)" and keeps
/// the reason — connection reset, timed out, TLS — in its source chain. Seven
/// large transcripts retried twenty times against an error message that never
/// said why; the queue recorded the URL and nothing else.
pub(crate) fn transport_error(error: &reqwest::Error) -> DaemonError {
    let mut message = error.to_string();
    let mut source: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(error);
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    if error.is_timeout() {
        message.push_str(" (timed out)");
    }
    // A connect failure sent nothing, so it says nothing about the artifact.
    // A failure after connecting may be the artifact's own doing, a body the
    // ingress cut off for its size, and stays a plain transport error.
    if error.is_connect() {
        return DaemonError::Unreachable(message);
    }
    DaemonError::Transport(message)
}

fn require_success(
    response: reqwest::blocking::Response,
) -> Result<reqwest::blocking::Response, DaemonError> {
    if response.status().is_success() {
        return Ok(response);
    }
    let status = response.status().as_u16();
    let body = response.text().unwrap_or_default();
    Err(DaemonError::Http { status, body })
}
