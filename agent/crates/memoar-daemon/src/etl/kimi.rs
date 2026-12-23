//! Project the committed Kimi Code context. turn.prompt and assistant.delta
//! are notifications and would duplicate the committed messages.
use super::Transcript;
use serde_json::{Value, json};
use std::path::Path;
pub(super) fn read(path: &Path, rows: Vec<Value>) -> Option<Transcript> {
    let agent = path.parent()?;
    let session = agent.parent()?.parent()?;
    let native = format!(
        "{}/{}",
        session.file_name()?.to_str()?,
        agent.file_name()?.to_str()?
    );
    let mut records = vec![];
    for mut row in rows {
        let ts = row["time"].clone();
        match row["type"].as_str()? {
            "context.append_message" => {
                records.push(json!({"message":row["message"].take(),"timestamp":ts}))
            }
            "context.append_loop_event" => {
                let e = &row["event"];
                match e["type"].as_str()?{
 "content.part"=>records.push(json!({"role":"assistant","content":[e["part"]],"timestamp":ts})),
 "tool.call"=>records.push(json!({"role":"assistant","tool_calls":[{"id":e["toolCallId"],"name":e["name"],"arguments":e["arguments"]}],"timestamp":ts})),
 "tool.result"=>records.push(json!({"role":"tool","tool_call_id":e["toolCallId"],"content":e["output"],"timestamp":ts})),
 _=>{}
 }
            }
            _ => {}
        }
    }
    (!records.is_empty()).then_some(Transcript {
        native,
        records,
        started: None,
    })
}
