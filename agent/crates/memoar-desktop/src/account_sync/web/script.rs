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
    let form = request.form.unwrap_or("return \"\";");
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
  const init = {{ method: "{method}", credentials: {credentials}, headers: Object.assign({{ Accept: {accept} }}, extra) }};
  const payload = {payload};
  if (payload !== null) {{
    const form = await (async () => {{ {form} }})();
    if (form instanceof Response) {{
      return JSON.stringify({{ status: form.status, body: "", retryAfter: retryAfter(form) }});
    }}
    if (form === null) return JSON.stringify({{ status: 401, body: "", retryAfter: null }});
    init.body = payload + form; init.headers["Content-Type"] = {content_type};
  }}
  const response = await fetch({url}, init);
  if ({binary} && response.ok) {{
    const bytes = new Uint8Array(await response.arrayBuffer());
    let raw = "";
    for (let at = 0; at < bytes.length; at += 32768) raw += String.fromCharCode.apply(null, bytes.subarray(at, at + 32768));
    return JSON.stringify({{ status: response.status, body: btoa(raw), retryAfter: retryAfter(response), contentType: response.headers.get("content-type") }});
  }}
  const text = await response.text();
  return JSON.stringify({{ status: response.status, body: text, retryAfter: retryAfter(response) }});
}} catch (error) {{
  return JSON.stringify({{ status: 0, body: "", retryAfter: null }});
}}"#,
        url = literal(&request.url),
        accept = if request.binary {
            "\"*/*\""
        } else {
            "\"application/json\""
        },
        binary = request.binary,
        credentials = if request.anonymous {
            "\"omit\""
        } else {
            "\"include\""
        },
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
    #[serde(default)]
    content_type: Option<String>,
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
        content_type: answer.content_type,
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
            form: None,
            binary: false,
            anonymous: false,
        };
        let script = body(&request);
        assert!(script.contains(r#"fetch("https://example.invalid/a\"b", init)"#));
        assert!(script.contains(r#"const payload = "x=\"1\"";"#));
        assert!(script.contains(r#"method: "POST""#));
        assert!(script.contains("const form = await (async () => { return \"\"; })();"));
    }

    #[test]
    fn a_form_script_appends_to_the_body_in_the_page() {
        let request = Request::post_form("https://example.invalid/", "a=1")
            .with_form("return \"&at=\" + globalThis.token;");
        let script = body(&request);
        assert!(script.contains(
            "const form = await (async () => { return \"&at=\" + globalThis.token; })();"
        ));
        assert!(script.contains("init.body = payload + form;"));
        assert!(script.contains("if (form === null) return JSON.stringify({ status: 401"));
        assert!(script.contains("application/x-www-form-urlencoded;charset=UTF-8"));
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

    #[test]
    fn a_binary_request_returns_base64_and_its_content_type() {
        let text = body(&Request::get("https://example.invalid/f"));
        assert!(text.contains("Accept: \"application/json\""));
        assert!(text.contains("if (false && response.ok)"));
        let file = body(&Request::get("https://example.invalid/f").binary());
        assert!(file.contains("Accept: \"*/*\""));
        assert!(file.contains("if (true && response.ok)"));
        assert!(file.contains("btoa(raw)"));
        assert!(file.contains("credentials: \"include\""));
        let signed = body(&Request::get("https://files.example.invalid/f").anonymous());
        assert!(signed.contains("credentials: \"omit\""));
        let response = answer(
            r#"{"status":200,"body":"AAEC/w==","retryAfter":null,"contentType":"image/png"}"#,
        )
        .unwrap();
        assert_eq!(response.bytes().unwrap(), vec![0, 1, 2, 255]);
        assert_eq!(response.content_type.as_deref(), Some("image/png"));
        assert!(
            answer(r#"{"status":200,"body":"%%","retryAfter":null}"#)
                .unwrap()
                .bytes()
                .is_err()
        );
    }
}
