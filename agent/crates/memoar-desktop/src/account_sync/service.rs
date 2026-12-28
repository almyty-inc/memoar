//! What one chat service has to say for account sync to read it.
//!
//! A service is one file implementing [`Service`]: where to sign in, how to
//! tell a signed-in session, how to list conversations and how to fetch one.
//! Everything else (the web view, pacing, backoff, the state kept between
//! passes, writing into the queue, the status line) is shared. See
//! `docs/account-sync.md` for the checklist.

use std::time::Duration;

use serde_json::Value;

/// The fixed facts about a service.
#[derive(Debug)]
pub struct ServiceInfo {
    /// Stable key for state on disk and in the UI: `chatgpt`, `claude`.
    pub id: &'static str,
    /// The service's own name, for people.
    pub name: &'static str,
    /// The source the archive files its conversations under.
    pub source: &'static str,
    /// The source its attachment files go up under: `<source>-file`.
    pub file_source: &'static str,
    /// The page the hidden web view opens to make requests from. Any page on
    /// the service's origin works, and a light one loads fastest.
    pub home: &'static str,
    /// Where the sign-in window starts.
    pub sign_in: &'static str,
}

/// How a request is sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Method {
    Get,
    /// A body and its content type.
    Post {
        body: String,
        content_type: &'static str,
    },
}

/// One request, made by the web view in the person's signed-in session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub url: String,
    pub method: Method,
    /// The body of an async JavaScript function the web view runs before the
    /// request. Returns headers, a failed session Response, or `null` for a
    /// signed-out session. The token and session body never reach Rust.
    pub headers: Option<&'static str>,
    /// The body of an async JavaScript function the web view runs after the
    /// header script, in the same page, for a POST. Returns text appended to
    /// the body: a form field the page keeps, such as Gemini's request token,
    /// which then never reaches Rust either.
    pub form: Option<&'static str>,
    /// Read the body as bytes. The web view hands them over base64-encoded,
    /// since a script can only return text, and `Response::bytes` decodes them.
    pub binary: bool,
    /// Send no cookies: for a signed link on another origin, whose signature
    /// is the credential and whose host would refuse a credentialed read.
    pub anonymous: bool,
}

impl Request {
    #[must_use]
    pub fn get(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            method: Method::Get,
            headers: None,
            form: None,
            binary: false,
            anonymous: false,
        }
    }

    /// A form POST: `body` as `application/x-www-form-urlencoded`.
    #[must_use]
    pub fn post_form(url: impl Into<String>, body: impl Into<String>) -> Self {
        Self {
            method: Method::Post {
                body: body.into(),
                content_type: "application/x-www-form-urlencoded;charset=UTF-8",
            },
            ..Self::get(url)
        }
    }

    #[must_use]
    pub fn with_headers(mut self, script: &'static str) -> Self {
        self.headers = Some(script);
        self
    }

    /// Appends what `script` returns, run in the page, to a POST body.
    #[must_use]
    pub fn with_form(mut self, script: &'static str) -> Self {
        self.form = Some(script);
        self
    }

    /// For a file: images, PDFs and documents an account stores.
    #[must_use]
    pub fn binary(mut self) -> Self {
        self.binary = true;
        self
    }

    #[must_use]
    pub fn anonymous(mut self) -> Self {
        self.anonymous = true;
        self
    }
}

/// What came back. `status` 0 means the request never left the web view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    /// Text, or base64 for a binary request.
    pub body: String,
    /// `Retry-After`, in seconds, when the service sent one.
    pub retry_after: Option<u64>,
    /// The `Content-Type` the service sent, for a binary request.
    pub content_type: Option<String>,
}

impl Response {
    /// The bytes of a binary request's body.
    ///
    /// # Errors
    /// When the body is not the base64 a binary request returns.
    pub fn bytes(&self) -> Result<Vec<u8>, TransportError> {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(self.body.as_bytes())
            .map_err(|_| TransportError::Script("the file came back unreadable".to_owned()))
    }
}

/// Why a request produced no response at all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportError {
    /// The web view could not open the service's page.
    NotReady(String),
    Timeout,
    Script(String),
}

/// Sends requests from inside the signed-in web view. A fake in the tests.
pub trait Transport {
    /// # Errors
    /// When the request could not be made at all.
    fn send(&mut self, request: &Request) -> Result<Response, TransportError>;
}

/// Why a pass stopped, or one conversation was skipped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncError {
    /// The session holds no sign-in, or it expired.
    SignedOut,
    /// 429 or 403: the service wants fewer requests.
    Throttled { retry_after: Option<Duration> },
    /// 5xx, or the web view could not reach the service.
    Unavailable(String),
    /// The answer did not have the shape this code reads. Names what was missing.
    Shape(String),
    /// Any other HTTP status.
    Http(u16),
    /// Writing the conversation into the queue failed.
    Store(String),
}

impl SyncError {
    /// Whether the pass can go on with the next conversation.
    #[must_use]
    pub fn skips_one(&self) -> bool {
        matches!(self, Self::Shape(_) | Self::Http(_))
    }
}

impl From<TransportError> for SyncError {
    fn from(error: TransportError) -> Self {
        match error {
            TransportError::NotReady(why) => Self::Unavailable(why),
            TransportError::Timeout => Self::Unavailable("the request timed out".to_owned()),
            TransportError::Script(why) => Self::Unavailable(why),
        }
    }
}

/// One conversation as the list names it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Summary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    pub id: String,
    /// The service's own last-change stamp, compared as text. A conversation
    /// whose stamp differs from the one kept is fetched again.
    pub updated: String,
    /// The title, for a service whose conversation itself does not carry
    /// one (Gemini): `fetch` writes it next to the conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// One page of the list, newest change first.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Page {
    pub items: Vec<Summary>,
    /// Where the next page starts, `None` on the last one.
    pub next: Option<String>,
}

/// What a signed-in check learns: the account the list is read from.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Account {
    /// An organization or workspace id where the service has one.
    pub scope: String,
}

/// One chat service.
pub trait Service: Send + Sync {
    fn info(&self) -> &'static ServiceInfo;
    /// Services with a stable full history listing can inventory before fetching.
    fn inventory_first(&self) -> bool {
        false
    }
    /// Whether the endpoints were checked against a real signed-in account.
    /// An unverified service is built from public sources only, and the page
    /// says so next to its name.
    fn verified(&self) -> bool {
        true
    }

    /// Whether the session is signed in, and to what.
    ///
    /// # Errors
    /// [`SyncError::SignedOut`] when it is not.
    fn account(&self, transport: &mut dyn Transport) -> Result<Account, SyncError>;

    /// One page of conversations, starting at `cursor`.
    ///
    /// # Errors
    /// When the request fails or the answer has an unknown shape.
    fn list(
        &self,
        transport: &mut dyn Transport,
        account: &Account,
        cursor: Option<&str>,
    ) -> Result<Page, SyncError>;

    /// One conversation's bytes, exactly as the service sent them.
    ///
    /// # Errors
    /// When the request fails.
    fn fetch(
        &self,
        transport: &mut dyn Transport,
        account: &Account,
        summary: &Summary,
    ) -> Result<Vec<u8>, SyncError>;

    /// How the service's attachment files are listed and downloaded, for a
    /// service whose files memoar reads.
    fn files(&self) -> Option<&dyn super::files::Files> {
        None
    }
}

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
