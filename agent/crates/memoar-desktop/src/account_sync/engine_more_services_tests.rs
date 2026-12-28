//! A pass against fake Gemini and consumer Copilot answers, shaped as the
//! public sources in `gemini.rs` and `copilot.rs` describe them.

use super::*;
use crate::account_sync::copilot::Copilot;
use crate::account_sync::gemini::Gemini;
use crate::account_sync::service::Method;

/// Answers batchexecute calls by RPC id and cursor, as Gemini frames them.
#[derive(Default)]
struct FakeGemini {
    asked: Vec<(String, String)>,
}

fn framed(rpc: &str, inner: &serde_json::Value) -> String {
    let line = json!([[
        "wrb.fr",
        rpc,
        inner.to_string(),
        null,
        null,
        null,
        "generic"
    ]])
    .to_string();
    format!(")]}}'\n\n{}\n{line}\n", line.len())
}

impl Transport for FakeGemini {
    fn send(&mut self, request: &Request) -> Result<Response, TransportError> {
        assert!(request.form.is_some(), "the token is added in the page");
        let Method::Post { body, .. } = &request.method else {
            panic!("batchexecute is a POST");
        };
        let rpc = if request.url.contains("rpcids=MaZiqc") {
            "MaZiqc"
        } else {
            "hNvQHb"
        };
        let cursor = if body.contains("more") { "more" } else { "" };
        self.asked.push((rpc.to_owned(), cursor.to_owned()));
        let inner = match (rpc, cursor) {
            ("MaZiqc", "") => json!([
                null,
                null,
                [["c_a", "Title A", null, null, null, [1_765_000_000, 0]]]
            ]),
            ("MaZiqc", _) => json!([null, null, []]),
            (_, "") => json!([
                [[["c_a", "r2"], null, [["second"]], [[["d2", ["two"]]]]]],
                "more"
            ]),
            _ => json!([[[["c_a", "r1"], null, [["first"]], [[["d1", ["one"]]]]]]]),
        };
        Ok(Response {
            status: 200,
            body: framed(rpc, &inner),
            retry_after: None,
            content_type: None,
        })
    }
}

#[test]
fn a_gemini_pass_lists_then_reads_every_page_of_turns() {
    let mut fake = FakeGemini::default();
    let mut state = connected();
    let mut kept = Kept::default();
    let outcome = run(
        &Gemini,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(3),
    );
    assert_eq!(outcome.fetched, 1);
    let stored: serde_json::Value = serde_json::from_slice(&kept.stored[0].1).unwrap();
    assert_eq!(stored["title"], "Title A");
    assert_eq!(stored["pages"].as_array().unwrap().len(), 2);
    assert_eq!(state.known["c_a"], "1765000000.000000000");
    let reads: Vec<_> = fake
        .asked
        .iter()
        .filter(|(rpc, _)| rpc == "hNvQHb")
        .collect();
    assert_eq!(reads.len(), 2);
}

#[test]
fn a_copilot_pass_keeps_the_history_with_the_listed_title() {
    let base = "https://copilot.microsoft.com/c/api/conversations";
    let mut fake = Fake::default();
    fake.json(
        &format!("{base}?api-version=2"),
        &json!({"results": [{"id": "k1", "title": "Tides", "updatedAt": "2026-12-04T10:00:00Z"}]}),
    );
    fake.json(
        &format!("{base}/k1/history?api-version=2"),
        &json!({"results": [{"author": {"type": "human"}, "content": [{"type": "text", "text": "hi"}]}]}),
    );
    let mut state = connected();
    let mut kept = Kept::default();
    let outcome = run(
        &Copilot,
        &mut fake,
        &mut state,
        &mut kept,
        &FakeClock::at(5),
        Limits::default(),
        &mut Jitter::seeded(3),
    );
    assert_eq!(outcome.fetched, 1);
    assert!(fake.headers_used.iter().all(|used| *used));
    let stored: serde_json::Value = serde_json::from_slice(&kept.stored[0].1).unwrap();
    assert_eq!(stored["format"], "copilot-web");
    assert_eq!(stored["title"], "Tides");
    assert_eq!(stored["history"]["results"][0]["content"][0]["text"], "hi");
}
