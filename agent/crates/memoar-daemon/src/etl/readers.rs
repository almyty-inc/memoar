use super::{Transcript, date, field, vibe};
use serde_json::Value;
use std::{collections::HashMap, fs, io::Read, path::Path};

pub(super) fn small(path: &Path, max: u64) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > max {
        return None;
    }
    let mut data = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(max + 1)
        .read_to_end(&mut data)
        .ok()?;
    (data.len() as u64 <= max).then_some(data)
}

fn metadata(path: &Path) -> Option<Value> {
    serde_json::from_slice(&small(path, 1024 * 1024)?).ok()
}

pub(super) fn workspace(source: &str, path: &Path) -> Option<String> {
    let parent = path.parent()?;
    let raw = match source {
        "deepseek-harness" => return super::deepseek::workspace(path),
        "trae" => {
            let meta = metadata(&parent.join("workspace.json"))?;
            return reqwest::Url::parse(meta["folder"].as_str()?)
                .ok()?
                .to_file_path()
                .ok()?
                .to_str()
                .map(str::to_owned);
        }
        "mistral-vibe" => metadata(&parent.join("meta.json"))?["origin_directory"]
            .as_str()?
            .to_owned(),
        "grok-cli" => metadata(&parent.join("summary.json"))?["info"]["cwd"]
            .as_str()?
            .to_owned(),
        "gemini-cli" => String::from_utf8(small(&parent.parent()?.join(".project_root"), 4096)?)
            .ok()?
            .trim()
            .to_owned(),
        _ => return None,
    };
    Path::new(&raw).is_absolute().then_some(raw)
}

fn lines(bytes: &[u8]) -> Option<Vec<Value>> {
    let mut records = vec![];
    for line in bytes
        .split(|b| *b == b'\n')
        .filter(|l| !l.trim_ascii().is_empty())
    {
        let row = serde_json::from_slice::<Value>(line).ok()?;
        if !row.is_object() {
            return None;
        }
        records.push(row);
    }
    Some(records)
}

fn push(records: &mut Vec<Value>, by_id: &mut HashMap<String, usize>, row: Value) {
    if let Some(key) = field(&row, &["uuid", "id"]) {
        if let Some(i) = by_id.get(key) {
            records[*i] = row;
            return;
        }
        by_id.insert(key.to_owned(), records.len());
    }
    records.push(row);
}

fn gemini(bytes: &[u8], legacy: bool) -> Option<Transcript> {
    let (header, list) = if legacy {
        let mut header = serde_json::from_slice::<Value>(bytes).ok()?;
        let rows = std::mem::take(header["messages"].as_array_mut()?);
        (header, rows)
    } else {
        let mut rows = lines(bytes)?.into_iter();
        (rows.next()?, rows.collect())
    };
    let native = field(&header, &["sessionId"])?.to_owned();
    let started = date(&header["startTime"]);
    let mut records = vec![];
    let mut by_id = HashMap::new();
    for mut row in list {
        if let Some(delta) = row.get_mut("$set") {
            if let Some(replacement) = delta.get_mut("messages") {
                records.clear();
                by_id.clear();
                for item in replacement.as_array_mut()? {
                    push(&mut records, &mut by_id, item.take());
                }
            }
            continue;
        }
        row["type"].as_str()?;
        push(&mut records, &mut by_id, row);
    }
    Some(Transcript {
        native,
        records,
        started,
    })
}

pub(super) fn read(source: &str, path: &Path, bytes: &[u8]) -> Option<Transcript> {
    match source {
        "mistral-vibe" => return vibe::read(path, bytes),
        "gemini-cli" => return gemini(bytes, path.extension()? == "json"),
        _ => {}
    }
    if source == "deepseek-harness" {
        let decoded;
        let input = if path.extension()? == "zstd" {
            decoded = super::deepseek::decode(bytes)?;
            &decoded
        } else {
            bytes
        };
        return super::deepseek::read(lines(input)?);
    }
    let rows = lines(bytes)?;
    if source == "kimi-code" {
        return super::kimi::read(path, rows);
    }
    let dir = path.parent()?;
    let mut records = Vec::new();
    let mut by_id = HashMap::new();
    let mut started = None;
    let mut native = None;
    let mut recognized = false;
    for row in rows {
        if let Some(key) = field(&row, &["sessionId", "session_id"]) {
            if native.as_deref().is_some_and(|s| s != key) {
                return None;
            }
            native = Some(key.to_owned());
        }
        recognized |= match source {
            "grok-cli" => {
                matches!(
                    row["type"].as_str(),
                    Some("user" | "assistant" | "tool_result")
                ) && row.get("content").is_some()
            }
            "kimi-cli" => {
                matches!(row["role"].as_str(), Some("user" | "assistant" | "tool"))
                    && row.get("content").is_some()
            }
            "qwen-code" | "qoder" | "qoder-cli" | "codebuddy" => {
                row["message"].is_object()
                    && (row["message"].get("content").is_some()
                        || row["message"]["parts"].is_array())
                    && (row["type"].is_string() || row["message"]["role"].is_string())
            }
            _ => return None,
        };
        push(&mut records, &mut by_id, row);
    }
    if !recognized {
        return None;
    }
    let fallback = match source {
        "grok-cli" | "kimi-cli" => dir.file_name()?.to_str()?,
        _ => path.file_stem()?.to_str()?,
    };
    if source == "grok-cli"
        && let Some(meta) = metadata(&dir.join("summary.json"))
    {
        started = date(&meta["created_at"]);
        if let Some(key) = meta["info"]["id"].as_str() {
            native = Some(key.to_owned());
        }
    }
    Some(Transcript {
        native: native.unwrap_or_else(|| fallback.to_owned()),
        records,
        started,
    })
}
