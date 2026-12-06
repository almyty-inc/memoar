//! Signing in through the browser: the OAuth 2.0 device authorization grant
//! (RFC 8628), the way `gh auth login` does it.
//!
//! The archive hands out a short code and a page of the web app. The page
//! opens in the browser, where somebody already signed in compares the code
//! with the one in the terminal and approves. Meanwhile this polls the archive
//! until it answers with a session, the same session a password sign-in gets.

use serde_json::{Value, json};
use std::io::Write;
use std::time::{Duration, Instant};

use crate::account::{AccountSession, sign_in_session};
use crate::api::{ApiClient, problem_message};
use crate::args::LoginArgs;
use crate::error::AppError;
use crate::http_error::http_error;
use crate::machine::machine_name;

/// How a browser sign-in shows itself.
#[derive(Debug, Clone, Copy)]
pub(crate) struct DeviceOptions {
    /// Off with `--no-browser`: only print the address.
    pub(crate) open_browser: bool,
    /// `--json`: one JSON line on stderr instead of sentences.
    pub(crate) json: bool,
}

/// What `POST /auth/device` answered.
#[derive(Debug, Clone)]
pub(crate) struct DeviceStart {
    pub(crate) device_code: String,
    pub(crate) user_code: String,
    pub(crate) verification_uri: String,
    pub(crate) verification_uri_complete: String,
    pub(crate) expires_in: Duration,
    pub(crate) interval: Duration,
}

/// RFC 8628 section 3.5: a `slow_down` adds five seconds, for good.
const SLOW_DOWN_STEP: Duration = Duration::from_secs(5);
/// Polls in a row that may fail to reach the archive before giving up. A
/// laptop changing networks loses a poll or two, and that is no reason to
/// make somebody start again.
const TRANSPORT_FAILURES_TOLERATED: u32 = 5;

/// How `login` proves who is at the keyboard: through the browser, or with
/// what the command line names.
pub(crate) fn login_session(
    args: &LoginArgs,
    json: bool,
    endpoint: &str,
) -> Result<AccountSession, AppError> {
    if !args.uses_browser() {
        return sign_in_session(
            endpoint,
            args.email.as_deref(),
            args.password.as_deref(),
            args.token.as_deref(),
            "login",
        );
    }
    // A program that ran `login --json` with nothing to sign in with must not
    // be left waiting on a browser it never asked for.
    if json && !args.web {
        return Err(AppError::usage(
            "login --json needs --email and --password, or --token. Add --web to sign in through the browser: the code and address then arrive as one JSON line on stderr.",
        ));
    }
    sign_in_with_browser(
        endpoint,
        &machine_name(),
        DeviceOptions {
            open_browser: !args.no_browser,
            json,
        },
    )
}

/// Signs in through the browser and waits for the answer.
pub(crate) fn sign_in_with_browser(
    endpoint: &str,
    client_name: &str,
    options: DeviceOptions,
) -> Result<AccountSession, AppError> {
    let api = ApiClient::new(endpoint, None);
    let started = api
        .post("/auth/device", &json!({ "clientName": client_name }))
        .map_err(|error| match error.http_status {
            Some(404) => AppError::refused(
                "MEMOAR_BROWSER_LOGIN_UNAVAILABLE",
                "This archive does not offer browser sign-in.",
                "Sign in with --email, or with --token and an API key from Settings > API keys.",
            ),
            _ => error,
        })?;
    let start = parse_start(&started)?;
    announce(&start, options);
    poll(&api, &start, &mut std::thread::sleep)
}

pub(crate) fn parse_start(body: &Value) -> Result<DeviceStart, AppError> {
    let text = |field: &str| {
        body.get(field)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| {
                AppError::network(format!("browser sign-in response did not include {field}"))
            })
    };
    let seconds = |field: &str, fallback: u64| {
        Duration::from_secs(body.get(field).and_then(Value::as_u64).unwrap_or(fallback))
    };
    Ok(DeviceStart {
        device_code: text("deviceCode")?,
        user_code: text("userCode")?,
        verification_uri: text("verificationUri")?,
        verification_uri_complete: text("verificationUriComplete")?,
        expires_in: seconds("expiresIn", 600),
        // At least a second, whatever the archive says, so a mistake there
        // cannot turn this into a busy loop against it.
        interval: seconds("interval", 5).max(Duration::from_secs(1)),
    })
}

/// Opens the page and says what to compare. The sentences go to stderr, so
/// stdout keeps only the result.
fn announce(start: &DeviceStart, options: DeviceOptions) {
    let opened = options.open_browser && crate::browser::open(&start.verification_uri_complete);
    let mut stderr = std::io::stderr().lock();
    let _ = if options.json {
        writeln!(
            stderr,
            "{}",
            json!({
                "event": "login.device",
                "userCode": start.user_code,
                "verificationUri": start.verification_uri,
                "verificationUriComplete": start.verification_uri_complete,
                "expiresIn": start.expires_in.as_secs(),
                "browserOpened": opened
            })
        )
    } else if opened {
        writeln!(
            stderr,
            "Opening {}\nCode: {} (confirm it matches the browser)",
            start.verification_uri_complete, start.user_code
        )
    } else {
        writeln!(
            stderr,
            "Open {} in a browser to sign in.\nCode: {} (confirm it matches the browser)",
            start.verification_uri_complete, start.user_code
        )
    };
    let _ = stderr.flush();
}

/// What one poll came to, short of an error.
enum Poll {
    Granted(AccountSession),
    Pending,
    SlowDown,
    Unreachable(AppError),
}

/// Polls until the browser answers or the codes expire. `sleep` is how it
/// waits, so a test can poll without waiting.
pub(crate) fn poll(
    api: &ApiClient,
    start: &DeviceStart,
    sleep: &mut dyn FnMut(Duration),
) -> Result<AccountSession, AppError> {
    let deadline = Instant::now() + start.expires_in;
    let mut interval = start.interval;
    let mut unreachable = 0;
    loop {
        sleep(interval);
        if Instant::now() >= deadline {
            return Err(expired());
        }
        match poll_once(api, &start.device_code)? {
            Poll::Granted(session) => return Ok(session),
            Poll::Pending => unreachable = 0,
            Poll::SlowDown => {
                unreachable = 0;
                interval += SLOW_DOWN_STEP;
            }
            Poll::Unreachable(error) => {
                unreachable += 1;
                if unreachable >= TRANSPORT_FAILURES_TOLERATED {
                    return Err(error);
                }
            }
        }
    }
}

fn poll_once(api: &ApiClient, device_code: &str) -> Result<Poll, AppError> {
    let request = api
        .client
        .post(api.url("/auth/device/token"))
        .json(&json!({ "deviceCode": device_code }));
    let response = match request.send() {
        Ok(response) => response,
        Err(error) => return Ok(Poll::Unreachable(AppError::network(error.to_string()))),
    };
    let status = response.status().as_u16();
    let body = response.text().unwrap_or_default();
    if (200..300).contains(&status) {
        let auth: Value = serde_json::from_str(&body).map_err(|error| {
            AppError::network(format!("invalid browser sign-in response: {error}"))
        })?;
        return AccountSession::from_auth_response(&auth).map(Poll::Granted);
    }
    let code = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|problem| {
            problem
                .get("code")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
    match (code.as_deref(), status) {
        (Some("authorization_pending"), _) | (None, 428) => Ok(Poll::Pending),
        // The archive's ordinary rate limit answers 429 too, and backing off
        // is the right answer to either.
        (Some("slow_down"), _) | (_, 429) => Ok(Poll::SlowDown),
        (Some("access_denied"), _) => Err(denied()),
        (Some("expired_token" | "invalid_grant"), _) | (None, 410) => Err(expired()),
        (_, 500..=599) => Ok(Poll::Unreachable(AppError::network(problem_message(
            status, &body,
        )))),
        _ => Err(http_error(status, &body)),
    }
}

fn denied() -> AppError {
    AppError {
        kind: "auth".to_owned(),
        ..AppError::refused(
            "MEMOAR_LOGIN_DENIED",
            "The sign-in was denied in the browser.",
            "Run memoar login again to start over.",
        )
    }
}

fn expired() -> AppError {
    AppError {
        kind: "auth".to_owned(),
        ..AppError::refused(
            "MEMOAR_LOGIN_EXPIRED",
            "The sign-in code expired before it was approved.",
            "Run memoar login again for a new code.",
        )
    }
}
