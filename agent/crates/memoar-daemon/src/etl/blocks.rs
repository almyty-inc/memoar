use super::{field, id};
use serde_json::{Value, json};

fn items(v: &Value) -> &[Value] {
    v.as_array()
        .map_or_else(|| std::slice::from_ref(v), Vec::as_slice)
}

fn text(v: &Value) -> String {
    items(v)
        .iter()
        .filter_map(|s| {
            s.as_str()
                .or_else(|| field(s, &["text", "thinking", "output", "error", "description"]))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn tool(call: &Value, blocks: &mut Vec<Value>) {
    let f = call.get("function").unwrap_or(call);
    let Some(name) = field(f, &["name"]) else {
        return;
    };
    let call_id = field(call, &["id", "callId"]).unwrap_or(name);
    let arg = f
        .get("arguments")
        .or_else(|| f.get("input"))
        .or_else(|| f.get("args"));
    let data = match arg {
        Some(a) if a.is_object() => a.clone(),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({"arguments":s})),
        _ => json!({}),
    };
    blocks.push(json!({"kind":"tool_call","callId":call_id,"name":name,"data":data}));
    for r in items(&call["result"]) {
        let response = &r["functionResponse"]["response"];
        if !response.is_null() {
            blocks.push(json!({"kind":"tool_result","callId":call_id,"text":text(response),"data":response.as_object().cloned().unwrap_or_default()}));
        }
    }
}

pub(super) fn extract(row: &Value, msg: &Value, tid: &str, role: &str) -> Vec<Value> {
    let mut out = Vec::new();
    if role == "tool" {
        let mut block = json!({"kind":"tool_result","text":text(&msg["content"])});
        if let Some(key) = field(msg, &["tool_call_id", "toolCallId"]) {
            block["callId"] = json!(key);
        }
        out.push(block);
    } else {
        let reasoning = (row["type"] == "reasoning").then_some(&row["summary"]);
        for thoughts in [&row["thoughts"], &msg["reasoning_content"]]
            .into_iter()
            .chain(reasoning)
        {
            let t = text(thoughts);
            if !t.is_empty() {
                out.push(json!({"kind":"thinking","text":t}));
            }
        }
        let parts = msg
            .get("content")
            .or_else(|| msg.get("parts"))
            .or_else(|| msg.pointer("/message/parts"))
            .unwrap_or(&Value::Null);
        for p in items(parts) {
            if let Some(c) = p.get("functionCall") {
                tool(c, &mut out);
                continue;
            }
            if let Some(r) = p.get("functionResponse") {
                out.push(json!({"kind":"tool_result","callId":field(r,&["id","name"]).unwrap_or("tool"),"text":text(&r["response"]),"data":r["response"].as_object().cloned().unwrap_or_default()}));
                continue;
            }
            match p["type"].as_str(){
 Some("tool_use")=>tool(p,&mut out),
 Some("tool_result")=>out.push(json!({"kind":"tool_result","callId":field(p,&["tool_use_id","tool_call_id"]).unwrap_or("tool"),"text":text(&p["content"])})),
 Some("thinking"|"think"|"reasoning")=>out.push(json!({"kind":"thinking","text":text(p)})),
 Some("image"|"image_url"|"file"|"document"|"input_image")=>out.push(json!({"kind":"attachment","text":field(p,&["name","filename"]).unwrap_or("Attachment"),"ext":{"referenceOnly":true}})),
 _=>{
 let t=text(p);if !t.is_empty(){out.push(json!({"kind":"text","text":t}));}
 }
 }
        }
        for c in items(&msg["tool_calls"])
            .iter()
            .chain(items(&msg["toolCalls"]))
        {
            tool(c, &mut out);
        }
    }
    for (n, b) in out.iter_mut().enumerate() {
        b["id"] = json!(id(&format!("{tid}/{n}")));
    }
    out
}
