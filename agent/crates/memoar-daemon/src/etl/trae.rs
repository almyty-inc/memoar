//! Only project the conversation records of a TRAE workspace. Its settings,
//! state and account details share the same SQLite file and must stay local.
use super::{Transcript, date, field};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::{collections::BTreeMap, path::Path};

pub(super) fn read(path: &Path) -> Option<Vec<Transcript>> {
    if path.is_symlink() {
        return None;
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")
        .ok()?;
    let mut query=db.prepare("SELECT CAST(value AS TEXT) FROM ItemTable WHERE key='memento/icube-ai-agent-storage' OR key GLOB 'memento/icube-ai-chat-storage-*' OR key GLOB 'memento/icube-ai-ng-chat-storage-*'").ok()?;
    let mut rows = query.query([]).ok()?;
    let mut sessions = BTreeMap::new();
    let mut left = super::MAX_ARTIFACT_BYTES;
    while let Some(row) = rows.next().ok()? {
        let data = row.get_ref(0).ok()?.as_str().ok()?;
        left = left.checked_sub(data.len() as u64)?;
        let v: Value = serde_json::from_str(data).ok()?;
        let mut add = |obj: &Value, fallback: Option<&str>| {
            let Some(native) = field(obj, &["sessionId", "id"]).or(fallback) else {
                return;
            };
            let Some(messages) = obj["messages"].as_array() else {
                return;
            };
            let mut records = vec![];
            for item in messages {
                let role = field(item, &["role"]).unwrap_or("");
                if !matches!(role, "user" | "assistant" | "tool") {
                    continue;
                }
                let mut r = item.clone();
                if r.get("content").is_none() {
                    let Some(t) = field(item, &["text", "message", "body", "prompt", "response"])
                    else {
                        continue;
                    };
                    r["content"] = Value::String(t.to_owned());
                }
                records.push(r);
            }
            if records.is_empty() {
                return;
            }
            let doc = Transcript {
                native: native.to_owned(),
                records,
                started: date(&obj["createdAt"]),
            };
            sessions
                .entry(native.to_owned())
                .and_modify(|s: &mut Transcript| {
                    if s.records.len() < doc.records.len() {
                        s.records.clone_from(&doc.records);
                    }
                })
                .or_insert(doc);
        };
        add(&v, None);
        for key in ["sessions", "entries", "list", "conversations"] {
            if let Some(items) = v[key].as_object() {
                for (id, obj) in items {
                    add(obj, Some(id));
                }
            }
            if let Some(items) = v[key].as_array() {
                for obj in items {
                    add(obj, None);
                }
            }
        }
    }
    (!sessions.is_empty()).then(|| sessions.into_values().collect())
}
