//! DeepSeek Harness writes a stream of independent zstd frames. Older
//! generations alongside the committed one are migration backups.
use super::{MAX_ARTIFACT_BYTES, Transcript, date, field};
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;

pub(super) fn decode(mut bytes: &[u8]) -> Option<Vec<u8>> {
    let mut plain = vec![];
    while !bytes.is_empty() {
        let n = bytes.len();
        let mut decoder = ruzstd::decoding::StreamingDecoder::new(bytes).ok()?;
        (&mut decoder)
            .take(MAX_ARTIFACT_BYTES + 1 - plain.len() as u64)
            .read_to_end(&mut plain)
            .ok()?;
        if plain.len() as u64 > MAX_ARTIFACT_BYTES {
            return None;
        }
        bytes = decoder.into_inner();
        if bytes.len() >= n {
            return None;
        }
    }
    Some(plain)
}

pub(super) fn workspace(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut head = vec![];
    if path.extension()? == "zstd" {
        let decoder = ruzstd::decoding::StreamingDecoder::new(file).ok()?;
        decoder.take(65536).read_to_end(&mut head).ok()?;
    } else {
        file.take(65536).read_to_end(&mut head).ok()?;
    }
    let header: Value = serde_json::from_slice(head.split(|b| *b == b'\n').next()?).ok()?;
    field(&header, &["cwd"]).map(str::to_owned)
}

pub(super) fn read(rows: Vec<Value>) -> Option<Transcript> {
    let mut rows = rows.into_iter();
    let header = rows.next()?;
    if header["type"] != "session" || header["version"].as_u64()? > 3 {
        return None;
    }
    let native = field(&header, &["id"])?.to_owned();
    let mut records = vec![];
    for r in rows {
        if !matches!(
            r["type"].as_str()?,
            "user/message" | "assistant/message" | "tool/message"
        ) {
            continue;
        }
        let data = &r["data"];
        let mut message = data.get("message").unwrap_or(data).clone();
        if !message["role"].is_string() || message.get("content").is_none() {
            return None;
        }
        if let Some(model) = message.pointer("/source/model").cloned() {
            message["model"] = model;
        }
        records.push(json!({"message":message,"timestamp":r["time"],"tokens":{"input":data["usage"]["inputTokens"],"output":data["usage"]["outputTokens"]}}));
    }
    Some(Transcript {
        native,
        records,
        started: date(&header["createdAt"]),
    })
}
