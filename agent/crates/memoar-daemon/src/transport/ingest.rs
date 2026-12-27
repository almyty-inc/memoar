//! The artifact upload request and the capability question that decides its
//! shape. Every header an artifact upload carries is set here.

use reqwest::blocking::RequestBuilder;
use std::time::Duration;

use super::HttpTransport;
use crate::capabilities::IngestCapabilities;
use crate::error::DaemonError;
use crate::header_path::encode_source_path;
use crate::queue::QueuedArtifact;
use crate::wire::UploadBody;

/// `GET /capabilities` is small and public. A slow answer is treated as none.
const CAPABILITIES_TIMEOUT: Duration = Duration::from_secs(15);

/// The media type and name of a chat service's file, when the row has them,
/// as `extra` headers for [`HttpTransport::artifact_request`]. The name is
/// percent-encoded like the source path. A media type that is not a valid
/// header value is left out rather than failing the upload.
pub(crate) fn file_headers(artifact: &QueuedArtifact) -> Vec<(&'static str, String)> {
    let mut headers = Vec::new();
    if let Some(media) = artifact.content_type.as_deref().filter(|value| {
        value
            .bytes()
            .all(|byte| byte == b' ' || byte.is_ascii_graphic())
    }) {
        headers.push(("x-memoar-content-type", media.to_owned()));
    }
    if let Some(name) = &artifact.file_name {
        headers.push(("x-memoar-file-name", encode_source_path(name)));
    }
    headers
}
impl HttpTransport {
    /// The authorized `PUT /ingest/artifacts/{sha256}` for `body`.
    ///
    /// `extra` adds headers a kind of source needs beyond the ones every
    /// artifact carries, such as a file's name and media type.
    pub(crate) fn artifact_request(
        &self,
        artifact: &QueuedArtifact,
        body: UploadBody,
        extra: &[(&str, String)],
    ) -> Result<RequestBuilder, DaemonError> {
        let mut url = format!("{}/ingest/artifacts/{}", self.endpoint, artifact.sha256);
        if let Some(base) = &body.base {
            // A hex digest and a number, so nothing needs escaping.
            url.push_str(&format!("?base={}&offset={}", base.sha256, base.offset));
        }
        let mut request = self
            .authorize(self.client.put(url))?
            .header(
                "x-memoar-source",
                memoar_connectors::wire_source(&artifact.source),
            )
            .header(
                "x-memoar-source-path",
                encode_source_path(&artifact.upload_path()),
            )
            .header("content-type", "application/octet-stream");
        if body.zstd {
            request = request.header("content-encoding", "zstd");
        }
        for (name, value) in extra {
            request = request.header(*name, value);
        }
        Ok(request.body(body.bytes))
    }

    /// What the archive's `GET /capabilities` says about ingest. The route is
    /// public, so no credential is spent on it. Any failure is the defaults:
    /// an upload in the shape every archive takes.
    pub(crate) fn fetch_capabilities(&self) -> IngestCapabilities {
        let response = self
            .client
            .get(format!("{}/capabilities", self.endpoint))
            .timeout(CAPABILITIES_TIMEOUT)
            .send();
        match response {
            Ok(response) if response.status().is_success() => response
                .text()
                .map(|body| IngestCapabilities::from_document(&body))
                .unwrap_or_default(),
            _ => IngestCapabilities::default(),
        }
    }
}
