//! `memoar login` through the browser (RFC 8628), against stand-in archives.

use serde_json::{Value, json};
use std::time::Duration;

use super::mock::{fixture_paths, spawn_mock_api};
use super::scripted::scripted;
use crate::account::sign_in_session;
use crate::api::ApiClient;
use crate::args::LoginArgs;
use crate::config::load_credential;
use crate::credential::Credential;
use crate::device_login::{DeviceOptions, parse_start, poll, sign_in_with_browser};
use crate::error::{EXIT_REFUSED, EXIT_USAGE};
use crate::http_error::http_error;
use crate::login::{login, summary};

fn started(interval: u64) -> Value {
    json!({
        "deviceCode": "device-code",
        "userCode": "BCDF-GHJK",
        "verificationUri": "http://127.0.0.1:9/device",
        "verificationUriComplete": "http://127.0.0.1:9/device?code=BCDF-GHJK",
        "expiresIn": 600,
        "interval": interval
    })
}

fn problem(status: u16, code: &str) -> (u16, Value) {
    (
        status,
        json!({"type": "https://memoar.dev/problems/x", "title": "x", "status": status, "code": code}),
    )
}

fn granted() -> (u16, Value) {
    (
        200,
        json!({"accessToken": "device-token", "expiresAt": "2099-01-01T00:00:00Z", "user": {"email": "person@example.com"}}),
    )
}

/// Polls with a clock that does not move, recording how long it was asked to wait.
fn poll_against(
    replies: Vec<(u16, Value)>,
) -> (
    Result<crate::account::AccountSession, crate::error::AppError>,
    Vec<Duration>,
) {
    let endpoint = scripted(replies);
    let api = ApiClient::new(&endpoint, None);
    let start = parse_start(&started(5)).unwrap();
    let mut waits = Vec::new();
    let result = poll(&api, &start, &mut |wait| waits.push(wait));
    (result, waits)
}

#[test]
fn polling_waits_the_interval_backs_off_when_told_and_ends_with_the_session() {
    let (result, waits) = poll_against(vec![
        problem(428, "authorization_pending"),
        problem(429, "slow_down"),
        problem(428, "authorization_pending"),
        granted(),
    ]);
    let session = result.unwrap();
    assert_eq!(
        session.credential,
        Credential::Bearer("device-token".to_owned())
    );
    assert_eq!(session.email.as_deref(), Some("person@example.com"));
    let seconds: Vec<u64> = waits.iter().map(Duration::as_secs).collect();
    assert_eq!(
        seconds,
        [5, 5, 10, 10],
        "slow_down adds five seconds for good"
    );
}

#[test]
fn a_denial_in_the_browser_ends_the_login() {
    let (result, _) = poll_against(vec![
        problem(428, "authorization_pending"),
        problem(403, "access_denied"),
    ]);
    let error = result.unwrap_err();
    assert_eq!(error.code, "MEMOAR_LOGIN_DENIED");
    assert_eq!(error.exit_code, EXIT_REFUSED);
    assert!(!error.retryable);
    assert_eq!(error.message, "The sign-in was denied in the browser.");
}

#[test]
fn codes_that_expire_unapproved_end_the_login_and_say_to_start_again() {
    let (result, _) = poll_against(vec![
        problem(428, "authorization_pending"),
        problem(410, "expired_token"),
    ]);
    let error = result.unwrap_err();
    assert_eq!(error.code, "MEMOAR_LOGIN_EXPIRED");
    assert!(error.hint.contains("memoar login again"), "{}", error.hint);
    // A code already used up reads the same way to the person waiting.
    let (result, _) = poll_against(vec![problem(400, "invalid_grant")]);
    assert_eq!(result.unwrap_err().code, "MEMOAR_LOGIN_EXPIRED");
}

#[test]
fn an_archive_having_a_bad_moment_does_not_end_the_wait() {
    let (result, waits) = poll_against(vec![
        (503, json!({"title": "Service Unavailable"})),
        granted(),
    ]);
    assert!(result.is_ok());
    assert_eq!(waits.len(), 2);
}

#[test]
fn an_archive_without_browser_sign_in_says_so() {
    let endpoint = scripted(vec![(404, json!({"title": "Not Found", "status": 404}))]);
    let options = DeviceOptions {
        open_browser: false,
        json: true,
    };
    let error = sign_in_with_browser(&endpoint, "laptop", options).unwrap_err();
    assert_eq!(error.code, "MEMOAR_BROWSER_LOGIN_UNAVAILABLE");
    assert!(error.hint.contains("--email"), "{}", error.hint);
}

fn browser_args(endpoint: &str) -> LoginArgs {
    LoginArgs {
        endpoint: Some(endpoint.to_owned()),
        web: false,
        no_browser: true,
        no_service: true,
        email: None,
        password: None,
        token: None,
        machine_id: None,
        redact_secrets: false,
        redact_email_addresses: false,
        redact_home_paths: false,
    }
}

/// A bare `memoar login` is the browser, and everything after the session is
/// what a password login does: register, mint the capture key, store it.
#[test]
fn a_bare_login_signs_in_through_the_browser_and_stores_a_capture_key() {
    let (endpoint, requests, _server) = spawn_mock_api(6, None);
    let temp = tempfile::tempdir().unwrap();
    let paths = fixture_paths(&temp);
    std::fs::create_dir_all(&paths.home).unwrap();

    let result = login(&browser_args(&endpoint), false, &paths).unwrap();

    let host = endpoint
        .trim_start_matches("http://")
        .trim_end_matches("/v1");
    assert_eq!(
        result.data,
        Value::String(format!("Signed in to {host} as person@example.com"))
    );
    assert_eq!(
        load_credential(&paths).unwrap(),
        Credential::ApiKey("memoar_test-capture-key".to_owned())
    );
    let requests = requests.lock().unwrap();
    let asked: Vec<&str> = requests
        .iter()
        .map(|request| request.path.as_str())
        .collect();
    assert_eq!(asked[..2], ["/v1/auth/device", "/v1/auth/device/token"]);
    assert!(String::from_utf8_lossy(&requests[0].body).contains("clientName"));
    assert!(asked.contains(&"/v1/auth/api-keys"), "{asked:?}");
}

#[test]
fn login_json_does_not_wait_on_a_browser_it_was_not_asked_to_open() {
    let temp = tempfile::tempdir().unwrap();
    let paths = fixture_paths(&temp);
    // Port 9 answers nothing: a request here would fail as a network error,
    // not as the usage error asserted.
    let error = login(&browser_args("http://127.0.0.1:9/v1"), true, &paths).unwrap_err();
    assert_eq!(error.exit_code, EXIT_USAGE);
    assert!(error.message.contains("--web"), "{}", error.message);
}

#[test]
fn which_logins_use_the_browser() {
    let bare = browser_args("http://127.0.0.1:9/v1");
    assert!(bare.uses_browser());
    let with_email = LoginArgs {
        email: Some("person@example.com".to_owned()),
        ..browser_args("http://x/v1")
    };
    assert!(!with_email.uses_browser());
    let with_token = LoginArgs {
        token: Some("memoar_key".to_owned()),
        ..browser_args("http://x/v1")
    };
    assert!(!with_token.uses_browser());
    let asked = LoginArgs {
        web: true,
        token: Some("memoar_key".to_owned()),
        ..browser_args("http://x/v1")
    };
    assert!(
        asked.uses_browser(),
        "--web wins over a MEMOAR_TOKEN in the environment"
    );
}

/// A mistyped password during `memoar login` said the archive "does not
/// accept this credential any more" and to run `memoar login`, which is what
/// the person was doing.
#[test]
fn a_wrong_password_names_the_archive_and_what_it_refused() {
    let endpoint = scripted(vec![(
        401,
        json!({"title": "Unauthorized", "status": 401, "detail": "Invalid credentials"}),
    )]);
    let error = sign_in_session(
        &endpoint,
        Some("person@example.com"),
        Some("not the password"),
        None,
        "login",
    )
    .unwrap_err();
    let host = endpoint
        .trim_start_matches("http://")
        .trim_end_matches("/v1");
    assert_eq!(
        error.message,
        format!("{host} did not accept that email and password (HTTP 401)")
    );
    assert!(error.hint.contains("without --email"), "{}", error.hint);
    assert!(!error.hint.contains("any more"), "{}", error.hint);
    assert_eq!(error.code, "MEMOAR_UNAUTHORIZED");
    assert_eq!(error.exit_code, EXIT_REFUSED);

    // A stored key revoked later still gets the advice to sign in again.
    let later = http_error(401, "{}");
    assert!(later.hint.contains("Run memoar login"), "{}", later.hint);
}

#[test]
fn the_summary_names_a_key_that_could_not_be_revoked() {
    let data = json!({
        "endpoint": "https://api.memoar.dev/v1",
        "email": "person@example.com",
        "previousKey": {"revoked": false, "detail": "the archive refused", "hint": "Revoke it in the web app."}
    });
    assert_eq!(
        summary(&data),
        "Signed in to api.memoar.dev as person@example.com\nThe key the last login stored was not revoked: the archive refused\nhint: Revoke it in the web app."
    );
    assert_eq!(
        summary(&json!({"endpoint": "http://127.0.0.1:4000/v1"})),
        "Signed in to 127.0.0.1:4000"
    );
}
