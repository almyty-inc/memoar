//! Synthetic transcripts in the Claude Code and Codex formats, with only the
//! fields the trail readers look at. No real session is copied.

use serde_json::{Value, json};

pub struct Claude {
    session: String,
    cwd: String,
    extra: Value,
    lines: Vec<Value>,
    calls: usize,
}

impl Claude {
    pub fn new(session: &str, cwd: &str) -> Self {
        Self {
            session: session.to_string(),
            cwd: cwd.to_string(),
            extra: json!({}),
            lines: Vec::new(),
            calls: 0,
        }
    }

    /// A subagent transcript: every record carries the parent's session id.
    pub fn sidechain(parent: &str, agent: &str, cwd: &str) -> Self {
        let mut claude = Self::new(parent, cwd);
        claude.extra = json!({ "isSidechain": true, "agentId": agent });
        claude
    }

    fn record(&mut self, at: &str, kind: &str, message: Value, result: Option<Value>) {
        let mut record = json!({
            "sessionId": self.session, "cwd": self.cwd, "timestamp": at,
            "type": kind, "message": message,
        });
        if let Some(result) = result {
            record["toolUseResult"] = result;
        }
        if let (Some(target), Some(extra)) = (record.as_object_mut(), self.extra.as_object()) {
            target.extend(extra.clone());
        }
        self.lines.push(record);
    }

    fn call(&mut self, at: &str, name: &str, input: Value) -> String {
        self.calls += 1;
        let id = format!("toolu_{}", self.calls);
        let message = json!({ "role": "assistant", "model": "claude-example-1", "content": [
            { "type": "tool_use", "id": id, "name": name, "input": input }
        ]});
        self.record(at, "assistant", message, None);
        id
    }

    fn result(&mut self, at: &str, id: &str, content: &str, result: Value) {
        let message = json!({ "role": "user", "content": [
            { "type": "tool_result", "tool_use_id": id, "content": content }
        ]});
        self.record(at, "user", message, Some(result));
    }

    pub fn edit(&mut self, at: &str, path: &str, hunks: &[(u32, u32)]) {
        let id = self.call(at, "Edit", json!({ "file_path": path }));
        let patch: Vec<Value> = hunks
            .iter()
            .map(|(start, lines)| {
                json!({
                    "oldStart": start, "oldLines": 1, "newStart": start, "newLines": lines,
                    "lines": ["-synthetic", "+synthetic"],
                })
            })
            .collect();
        self.result(
            at,
            &id,
            "edited",
            json!({ "filePath": path, "structuredPatch": patch }),
        );
    }

    pub fn create(&mut self, at: &str, path: &str, lines: usize) {
        let id = self.call(at, "Write", json!({ "file_path": path }));
        let content = "line\n".repeat(lines);
        let result = json!({ "type": "create", "filePath": path, "content": content, "structuredPatch": [] });
        self.result(at, &id, "created", result);
    }

    pub fn read_file(&mut self, at: &str, path: &str) {
        let id = self.call(at, "Read", json!({ "file_path": path }));
        let result = json!({ "type": "text", "file": { "filePath": path, "content": "x" } });
        self.result(at, &id, "read", result);
    }

    pub fn bash(&mut self, at: &str, command: &str, stdout: &str) {
        let id = self.call(at, "Bash", json!({ "command": command }));
        self.result(at, &id, stdout, json!({ "stdout": stdout, "stderr": "" }));
    }

    pub fn text(&self) -> String {
        self.lines.iter().map(|l| format!("{l}\n")).collect()
    }
}

pub struct Codex {
    lines: Vec<Value>,
    calls: usize,
}

impl Codex {
    pub fn new(id: &str, cwd: &str) -> Self {
        let lines = vec![
            json!({ "timestamp": "2026-05-01T09:00:00Z", "type": "session_meta",
                    "payload": { "id": id, "cwd": cwd } }),
            json!({ "timestamp": "2026-05-01T09:00:00Z", "type": "turn_context",
                    "payload": { "cwd": cwd, "model": "gpt-example" } }),
        ];
        Self { lines, calls: 0 }
    }

    fn item(&mut self, at: &str, payload: Value) {
        self.lines
            .push(json!({ "timestamp": at, "type": "response_item", "payload": payload }));
    }

    fn next_id(&mut self) -> String {
        self.calls += 1;
        format!("call_{}", self.calls)
    }

    /// An `apply_patch` custom tool call touching `files`.
    pub fn patch(&mut self, at: &str, files: &[&str]) {
        let id = self.next_id();
        let mut input = String::from("*** Begin Patch\n");
        for file in files {
            input.push_str(&format!("*** Update File: {file}\n@@\n-old\n+new\n"));
        }
        input.push_str("*** End Patch\n");
        self.item(at, json!({ "type": "custom_tool_call", "name": "apply_patch", "call_id": id, "input": input }));
        self.item(
            at,
            json!({ "type": "custom_tool_call_output", "call_id": id, "output": "Success." }),
        );
    }

    /// A `shell` function call, the older rollout form.
    pub fn shell(&mut self, at: &str, command: &str, output: &str) {
        let id = self.next_id();
        let arguments = json!({ "command": ["bash", "-lc", command] }).to_string();
        self.item(at, json!({ "type": "function_call", "name": "shell", "call_id": id, "arguments": arguments }));
        let output = json!({ "output": output, "metadata": { "exit_code": 0 } }).to_string();
        self.item(
            at,
            json!({ "type": "function_call_output", "call_id": id, "output": output }),
        );
    }

    /// An `exec` custom tool call, the newer form, with its output in parts.
    pub fn exec(&mut self, at: &str, script: &str, output: &str) {
        let id = self.next_id();
        self.item(
            at,
            json!({ "type": "custom_tool_call", "name": "exec", "call_id": id, "input": script }),
        );
        let parts = json!([
            { "type": "input_text", "text": "Script completed\n" },
            { "type": "input_text", "text": output },
        ]);
        self.item(
            at,
            json!({ "type": "custom_tool_call_output", "call_id": id, "output": parts }),
        );
    }

    pub fn text(&self) -> String {
        self.lines.iter().map(|l| format!("{l}\n")).collect()
    }
}
