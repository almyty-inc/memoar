//! Reading Gemini's `batchexecute` answers.
//!
//! An answer opens with `)]}'`, then alternates length lines and JSON arrays.
//! The entry `["wrb.fr", <rpc>, <answer as a JSON string>, ...]` holds the
//! RPC's answer, and a null answer is Gemini refusing the call. Positions are
//! from github.com/kenn-io/agentsview `internal/importer/gemini_apps_sync.go`
//! (`geminiRPCPayload`, `geminiPage`, `geminiListEntry`), commit 1282720, and
//! github.com/HanaokaYuzu/Gemini-API `src/gemini_webapi/components/chat_mixin.py`
//! (`_fetch_recent_chats`, `read_chat`), commit f14269a.

use serde_json::{Value, json};

use crate::account_sync::service::{Page, Summary, SyncError};

/// The answer `rpc` returned, parsed from its JSON string.
pub(super) fn payload(body: &str, rpc: &str) -> Result<Value, SyncError> {
    let text = body.trim_start().trim_start_matches(")]}'");
    for line in text.lines().map(str::trim) {
        if !line.starts_with('[') {
            continue;
        }
        let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        for entry in &entries {
            if entry.get(0).and_then(Value::as_str) != Some("wrb.fr")
                || entry.get(1).and_then(Value::as_str) != Some(rpc)
            {
                continue;
            }
            let Some(inner) = entry.get(2).and_then(Value::as_str) else {
                return Err(SyncError::Shape(format!("Gemini refused {rpc}")));
            };
            return serde_json::from_str(inner)
                .map_err(|_| SyncError::Shape(format!("Gemini's {rpc} answer is not JSON")));
        }
    }
    Err(SyncError::Shape(format!(
        "Gemini's answer has no {rpc} entry"
    )))
}

/// The cursor at index 1, when there is one.
fn cursor(payload: &Value) -> Option<String> {
    payload
        .get(1)
        .and_then(Value::as_str)
        .filter(|next| !next.is_empty())
        .map(str::to_owned)
}

/// The array at `index`: an empty list when it is missing or null.
fn items<'a>(payload: &'a Value, index: usize, what: &str) -> Result<&'a [Value], SyncError> {
    if !payload.is_array() {
        return Err(SyncError::Shape(format!("{what} is not a list")));
    }
    match payload.get(index) {
        None | Some(Value::Null) => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        Some(_) => Err(SyncError::Shape(format!("{what} has no list at {index}"))),
    }
}

/// A `[seconds, nanos]` pair as a stamp that compares as text.
fn stamp(pair: &Value) -> Option<String> {
    let seconds = pair.get(0)?.as_u64()?;
    let nanos = pair.get(1).and_then(Value::as_u64).unwrap_or(0);
    Some(format!("{seconds}.{nanos:09}"))
}

/// One page of the `MaZiqc` list: chats at index 2, cursor at index 1.
pub(super) fn list_page(payload: &Value) -> Result<Page, SyncError> {
    let entries = items(payload, 2, "the conversation list")?;
    let mut page = Page::default();
    for entry in entries {
        let id = entry
            .get(0)
            .and_then(Value::as_str)
            .ok_or_else(|| SyncError::Shape("a listed conversation has no id".to_owned()))?;
        let updated = entry.get(5).and_then(stamp).ok_or_else(|| {
            SyncError::Shape("a listed conversation has no update time".to_owned())
        })?;
        let title = entry.get(1).and_then(Value::as_str).map(str::to_owned);
        page.items.push(Summary {
            created: None,
            id: id.to_owned(),
            updated,
            title: title.filter(|title| !title.is_empty()),
        });
    }
    page.next = cursor(payload).filter(|_| !page.items.is_empty());
    Ok(page)
}

/// How many turns one `hNvQHb` page holds (index 0) and its cursor.
pub(super) fn turn_page(payload: &Value) -> Result<(usize, Option<String>), SyncError> {
    Ok((
        items(payload, 0, "a conversation page")?.len(),
        cursor(payload),
    ))
}

/// What is stored for one conversation: the pages exactly as Gemini answered
/// them, with the list's id, title and update time, which the pages lack.
pub(super) fn document(summary: &Summary, pages: Vec<Value>) -> String {
    json!({
        "format": "gemini-web",
        "id": summary.id,
        "title": summary.title,
        "updated": summary.updated,
        "pages": pages,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(rpc: &str, inner: &Value) -> String {
        let entry = json!([[
            "wrb.fr",
            rpc,
            inner.to_string(),
            null,
            null,
            null,
            "generic"
        ]]);
        let line = entry.to_string();
        format!(
            ")]}}'\n\n{}\n{line}\n25\n[[\"e\",4,null,null,1]]\n",
            line.len()
        )
    }

    #[test]
    fn reads_the_rpc_answer_out_of_the_chunks() {
        let body = answer("MaZiqc", &json!([null, "next", []]));
        assert_eq!(payload(&body, "MaZiqc").unwrap(), json!([null, "next", []]));
        assert!(matches!(payload(&body, "hNvQHb"), Err(SyncError::Shape(_))));
        let refused = ")]}'\n10\n[[\"wrb.fr\",\"MaZiqc\",null,null,null,[7]]]\n";
        assert_eq!(
            payload(refused, "MaZiqc"),
            Err(SyncError::Shape("Gemini refused MaZiqc".to_owned()))
        );
    }

    #[test]
    fn lists_chats_with_their_title_and_update_time() {
        let page = list_page(&json!([
            null,
            "cur",
            [
                ["c_new", "Plan a trip", null, null, null, [1_766_000_000, 5]],
                ["c_old", "", null, null, null, [1_765_000_000, 0]]
            ]
        ]))
        .unwrap();
        assert_eq!(page.next.as_deref(), Some("cur"));
        assert_eq!(page.items[0].id, "c_new");
        assert_eq!(page.items[0].updated, "1766000000.000000005");
        assert_eq!(page.items[0].title.as_deref(), Some("Plan a trip"));
        assert_eq!(page.items[1].title, None);
        let last = list_page(&json!([null, null, null])).unwrap();
        assert!(last.items.is_empty() && last.next.is_none());
        assert!(list_page(&json!([null, null, [["c_x", "t"]]])).is_err());
        assert!(list_page(&json!({})).is_err());
    }

    #[test]
    fn a_stored_conversation_keeps_every_page_as_sent() {
        let summary = Summary {
            created: None,
            id: "c_1".to_owned(),
            updated: "1.000000000".to_owned(),
            title: Some("T".to_owned()),
        };
        let pages = vec![json!([[1], "k"]), json!([[2]])];
        assert_eq!(turn_page(&pages[0]).unwrap(), (1, Some("k".to_owned())));
        let stored: Value = serde_json::from_str(&document(&summary, pages.clone())).unwrap();
        assert_eq!(stored["pages"], json!(pages));
        assert_eq!(stored["format"], "gemini-web");
        assert_eq!(stored["title"], "T");
    }
}
