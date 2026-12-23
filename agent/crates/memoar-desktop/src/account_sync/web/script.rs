//! The JavaScript every platform's web view runs for one request.
//!
//! It is the body of an async function: WKWebView's `callAsyncJavaScript`
//! takes it as is, and WebKitGTK and WebView2 wrap it in an async arrow. It
//! calls `fetch` from the service's own page, so the request carries the
//! session's cookies exactly as the site's own UI does, and returns the status
//! and body as one JSON string. A header script runs first, in the same page,
//! so a token it reads stays there.

use serde::Deserialize;

use crate::account_sync::service::{Method, Request, Response, TransportError};

/// The function body for `request`.
#[must_use]
pub fn body(request: &Request) -> String {
    let literal = |text: &str| serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_owned());
    let headers = request.headers.unwrap_or("return {};");
    let (method, payload, content_type) = match &request.method {
        Method::Get => ("GET", "null".to_owned(), "null".to_owned()),
        Method::Post { body, content_type } => ("POST", literal(body), literal(content_type)),
    };
    format!(
        r#"try {{
  const extra = await (async () => {{ {headers} }})();
  function retryAfter(response) {{
    const raw = response.headers.get("retry-after")?.trim();
    if (!raw) return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) return seconds > 0 ? Math.ceil(seconds) : null;
    const date = Date.parse(response.headers.get("date") || "");
    const wait = Math.ceil((Date.parse(raw) - (Number.isFinite(date) ? date : Date.now())) / 1000);
    return Number.isFinite(wait) && wait > 0 ? wait : null;
  }}
  if (extra instanceof Response) {{
    return JSON.stringify({{ status: extra.status, body: "", retryAfter: retryAfter(extra) }});
  }}
  if (extra === null) return JSON.stringify({{ status: 401, body: "", retryAfter: null }});
  const init = {{ method: "{method}", credentials: "include", headers: Object.assign({{ Accept: "application/json" }}, extra) }};
  const payload = {payload};
  if (payload !== null) {{ init.body = payload; init.headers["Content-Type"] = {content_type}; }}
  const response = await fetch({url}, init);
  const text = await response.text();
  return JSON.stringify({{ status: response.status, body: text, retryAfter: retryAfter(response) }});
}} catch (error) {{
  return JSON.stringify({{ status: 0, body: "", retryAfter: null }});
}}"#,
        url = literal(&request.url),
    )
}

/// The same body as an expression, for engines that evaluate one.
#[must_use]
pub fn expression(request: &Request) -> String {
    format!("(async () => {{ {} }})()", body(request))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    status: u16,
    body: String,
    retry_after: Option<f64>,
}

/// Reads what the script returned.
///
/// # Errors
/// When the web view returned something else, such as an exception's text.
pub fn answer(returned: &str) -> Result<Response, TransportError> {
    let answer: Answer = serde_json::from_str(returned)
        .map_err(|_| TransportError::Script("the request script returned no answer".to_owned()))?;
    Ok(Response {
        status: answer.status,
        body: answer.body,
        // A positive number of seconds, as checked in the script.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        retry_after: answer.retry_after.map(|seconds| seconds as u64),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_url_and_body_are_quoted_not_spliced() {
        let request = Request {
            url: "https://example.invalid/a\"b".to_owned(),
            method: Method::Post {
                body: "x=\"1\"".to_owned(),
                content_type: "application/x-www-form-urlencoded",
            },
            headers: None,
        };
        let script = body(&request);
        assert!(script.contains(r#"fetch("https://example.invalid/a\"b", init)"#));
        assert!(script.contains(r#"const payload = "x=\"1\"";"#));
        assert!(script.contains(r#"method: "POST""#));
    }

    #[test]
    fn a_header_script_runs_first_in_the_page() {
        let script = body(&Request::get("https://example.invalid/").with_headers("return null;"));
        assert!(
            script.starts_with("try {\n  const extra = await (async () => { return null; })()")
        );
        assert!(script.contains("status: extra.status"));
        assert!(!script.contains(".catch(() => null)"));
        assert!(
            expression(&Request::get("https://example.invalid/")).starts_with("(async () => {")
        );
    }

    #[test]
    fn reads_the_answer_and_refuses_anything_else() {
        let response = answer(r#"{"status":429,"body":"x","retryAfter":30}"#).unwrap();
        assert_eq!(response.status, 429);
        assert_eq!(response.retry_after, Some(30));
        assert!(answer("TypeError: x").is_err());
    }
}
