//! Notes on the selected session, drawn above its transcript with their authors.

use serde_json::json;

use super::fixtures::{FIRST, chunk};
use super::{loaded, screen};
use crate::tui::notes::{NOTES_KEY, author_label};
use crate::tui::request::Response;
use crate::tui::update::apply;

fn with_notes() -> serde_json::Value {
    let mut first = chunk(FIRST);
    first[NOTES_KEY] = json!({ "items": [
        { "id": "n-1", "sessionId": FIRST, "kind": "note", "value": { "markdown": "Keep the raw tool output." },
          "author": { "kind": "user", "id": "u-1", "name": "Ada" }, "createdAt": "2026-08-21T10:00:00Z", "updatedAt": "2026-08-21T10:00:00Z" },
        { "id": "n-2", "sessionId": FIRST, "kind": "summary", "turnId": "t-9", "value": { "text": "The importer dropped results." },
          "author": { "kind": "agent", "id": "g-1", "name": "Claude" }, "createdAt": "2026-08-21T11:00:00Z", "updatedAt": "2026-08-21T11:00:00Z" },
        { "id": "n-3", "sessionId": FIRST, "kind": "note", "value": { "markdown": "Written before authors were kept." },
          "createdAt": "2026-08-21T12:00:00Z", "updatedAt": "2026-08-21T12:00:00Z" },
        { "id": "pin", "sessionId": FIRST, "kind": "pin", "value": {}, "createdAt": "2026-08-21T12:00:00Z", "updatedAt": "2026-08-21T12:00:00Z" }
    ] });
    first
}

#[test]
fn the_selected_session_shows_its_notes_with_their_authors() {
    let mut app = loaded(140, 40);
    apply(
        &mut app,
        Response::Transcript {
            session_id: FIRST.to_owned(),
            cursor: None,
            result: Ok(with_notes()),
        },
    );
    let frame = screen(&app);
    for expected in [
        "Notes (3)",
        "Note Ada",
        "Keep the raw tool output.",
        "Summary Claude (agent)",
        "on a later turn",
        "The importer dropped results.",
        "Note Unknown author",
        "Written before authors were kept.",
    ] {
        assert!(frame.contains(expected), "missing {expected:?} in\n{frame}");
    }
    assert!(
        frame.find("Notes (3)") < frame.find("Why does the importer drop tool output?"),
        "notes come before the turns\n{frame}"
    );
}

#[test]
fn a_session_without_notes_has_no_notes_section() {
    let mut app = loaded(140, 40);
    super::deliver_transcript(&mut app, FIRST);
    assert!(!screen(&app).contains("Notes ("));
}

#[test]
fn an_author_reads_the_same_as_in_the_web_app() {
    assert_eq!(author_label(None), "Unknown author");
    assert_eq!(
        author_label(Some(
            &json!({ "kind": "api_key", "id": "k", "name": "nightly" })
        )),
        "API key nightly"
    );
    assert_eq!(
        author_label(Some(&json!({ "kind": "user", "id": "u", "name": "" }))),
        "Person"
    );
}
