# Local session imports

Desktop and CLI share the same source settings and upload queue. The overview lists detected coding agents automatically. Use **Connect account** for chat providers. Detection alone does not grant access to chat accounts.

In **Settings → Sources**, choose how Memoar handles coding agents.

- **Automatic** (`memoar sources enable auto`) enables detected coding agents, including the readers below. This includes agents installed later. Explicit opt-outs stay off.
- **Manual** (`memoar sources disable auto`) keeps currently detected and enabled agents and explicit selections. Newly detected agents appear with sync off.
- Until you choose a mode, existing source defaults remain in effect. The local readers listed below require explicit activation in this mode.

Use `memoar sources list` to review the selection and `memoar sources enable gemini-cli` to enable one agent. A running service can start syncing enabled sources immediately. Run `memoar sync --plan` to inspect the capture window and project filters.

Turning off a source with its switch or `memoar sources disable gemini-cli` prevents new uploads from its queue, including retries. An upload already in flight may finish. Pending items stay local until the source is enabled again. Sessions already archived stay in the archive.

The readers build canonical bundles locally. The queued source keeps its own name for per-provider counts. Both the upload and its manifest use the existing `canonical-bundle` format. The archive assigns ownership and the machine from the authenticated ingest request. Upgrade the archive before enabling these readers on self-hosted clients.

| Source | Input | Verification |
| --- | --- | --- |
| Gemini CLI | Chat JSON and JSONL snapshots, including message resets | Local JSONL, synthetic replay |
| Grok CLI | Chat history and selected summary fields | Local JSONL, synthetic replay |
| Mistral Vibe | Current unified generation and checksum-verified projection chunks | Local store, synthetic generation |
| [Qwen Code](https://github.com/QwenLM/qwen-code/issues/17747) | Project chat JSONL with message parts | Synthetic |
| [Qoder IDE](https://docs.qoder.com/extensions/hooks) | Project transcript JSONL | Synthetic |
| [Qoder CLI](https://docs.qoder.com/zh/cli/sessions) | Project JSONL with nested messages | Synthetic, shape needs live confirmation |
| [CodeBuddy Code](https://www.codebuddy.ai/docs/cli/codebuddy-dir) | Project JSONL with nested messages | Synthetic, shape needs live confirmation |
| [Kimi CLI](https://github.com/MoonshotAI/kimi-cli/issues/1443) | Legacy context JSONL | Synthetic |
| [Kimi Code](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/guides/sessions.md) | Agent wire logs, committed messages and loop events | Synthetic |
| [TRAE IDE](https://github.com/yuanjing001/trae-chats-exporter) | Workspace SQLite, selected chat keys with embedded messages | Synthetic SQLite |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-persistence-jsonl/README.md) | Latest JSONL generation per session under `$DSH_HOME/sessions`, raw or concatenated Zstandard frames | Synthetic, SQLite backend excluded |

Directory detection is only evidence that a storage root exists. The readers extract supported transcript fields, including text and recognized tool calls. Binary attachments are not copied by these readers. Missing timestamps fall back to the session start or file time. A workspace exclusion can only match a workspace that was identified. Check unknown workspaces before enabling automatic capture. A TRAE workspace can contain several conversations, so counts of uploaded files can differ from session counts.

For an aggregate read-only audit, run `cargo test --manifest-path agent/Cargo.toml -p memoar-daemon --lib etl::tests::local_audit -- --ignored --nocapture`. The test reads the local sources even when disabled and never enqueues them. It prints counts and no transcripts.
