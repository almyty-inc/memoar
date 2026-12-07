import { describe, expect, it } from "vitest";
import type { Session } from "../libs/canonical/src/generated.js";
import { ParserRegistry, type SessionSeed } from "../libs/parsers/src/index.js";

/*
  What the Claude Code and Codex parsers say about other conversations, and
  how they date lines without a timestamp. Every line is generated.
*/

const SEED: SessionSeed = {
  id: "0191cafe-0000-7000-8000-000000009000",
  source: { vendor: "test", tool: "claude-code", version: "v1", machineId: "0191cafe-0000-7000-8000-000000009001", nativeSessionId: "seed" },
  workspace: { path: "/memoar/no-workspace" },
  createdAt: "2026-12-07T11:36:00.000Z",
  updatedAt: "2026-12-07T11:36:00.000Z",
  title: "claude-code imported session",
  models: [],
  tokenTotals: { input: 0, output: 0 },
  provenance: [{ kind: "native", sourceId: "x", capturedAt: "2026-12-07T11:36:00.000Z", parserVersion: "pending" }],
  visibility: { scope: "private", ownerId: "0191cafe-0000-7000-8000-000000009002" },
  ext: { rawArtifactId: "artifact" },
};

function parse(source: string, version: string, lines: readonly unknown[]): Session {
  const raw = Buffer.from(lines.map((line) => JSON.stringify(line)).join("\n"));
  const result = new ParserRegistry().parse({ source, version, raw, seed: { ...SEED, source: { ...SEED.source, tool: source } } });
  if (result.kind !== "parsed") throw new Error(`not parsed: ${result.kind}`);
  return result.sessions[0]!;
}

let next = 0;
const uuid = () => `0191cafe-0000-7000-8000-${(0x9100 + (next += 1)).toString(16).padStart(12, "0")}`;
const OWN = "0191cafe-0000-7000-8000-0000000091aa";

function user(text: string, timestamp: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "user", uuid: uuid(), parentUuid: null, sessionId: OWN, timestamp, message: { role: "user", content: text }, ...extra };
}

describe("Claude Code lineage", () => {
  it("names the session that started this one as a subprocess", () => {
    const session = parse("claude-code", "v1", [
      { type: "derived-from", v: 1, sessionId: OWN, sessions: [{ type: "claude_code_session", id: "parent-native", via: "subprocess", started: OWN }] },
      user("Summarise the diff", "2026-07-14T09:00:00.000Z"),
    ]);
    expect(session.ext).toEqual({ rawArtifactId: "artifact", claudeCode: { spawnedBy: "parent-native" } });
  });

  it("names an earlier part, but not itself, when derived by compaction", () => {
    const self = parse("claude-code", "v1", [
      user("Keep going", "2026-07-14T09:00:00.000Z"),
      { type: "derived-from", v: 1, sessionId: OWN, sessions: [{ type: "claude_code_session", id: OWN, via: "compact" }] },
    ]);
    expect(self.ext, "compaction inside one file links nothing").toEqual({ rawArtifactId: "artifact" });
    const other = parse("claude-code", "v1", [
      { type: "derived-from", v: 1, sessionId: OWN, sessions: [{ type: "claude_code_session", id: "earlier-native", via: "compact" }] },
      user("Keep going", "2026-07-14T09:00:00.000Z"),
    ]);
    expect(other.ext).toEqual({ rawArtifactId: "artifact", claudeCode: { derivedFrom: { nativeSessionId: "earlier-native", via: "compact" } } });
  });

  it("marks a transcript that opens with the carried-over summary as a continuation", () => {
    const session = parse("claude-code", "v1", [
      user("<local-command-caveat>ignore</local-command-caveat>", "2026-07-14T09:00:00.000Z", { isMeta: true }),
      user("This session is being continued from a previous conversation that ran out of context.", "2026-07-14T09:00:01.000Z"),
      user("Next step", "2026-07-14T09:01:00.000Z"),
    ]);
    expect(session.ext).toEqual({ rawArtifactId: "artifact", claudeCode: { continuation: true } });
    const ordinary = parse("claude-code", "v1", [user("This session is about something else", "2026-07-14T09:00:00.000Z")]);
    expect(ordinary.ext).toEqual({ rawArtifactId: "artifact" });
  });

  it("takes a subagent's parent from its directory when no agent id names it", () => {
    const parent = "0191cafe-0000-7000-8000-0000000091ee";
    const raw = Buffer.from(JSON.stringify(user("Look this up", "2026-07-14T09:00:00.000Z", { isSidechain: true })));
    const seed = { ...SEED, source: { ...SEED.source, nativeSessionId: `path:m:/home/dev/.claude/projects/-w/${parent}/subagents/agent-x.jsonl` } };
    const result = new ParserRegistry().parse({ source: "claude-code", version: "v1", raw, seed });
    if (result.kind !== "parsed") throw new Error("not parsed");
    expect(result.sessions[0]!.ext).toEqual({ rawArtifactId: "artifact", claudeCode: { parentNativeSessionId: parent } });
  });

  it("dates an undated summary line from the turns around it, never from the capture", () => {
    const session = parse("claude-code", "v1", [
      { type: "summary", summary: "Leading summary", leafUuid: uuid() },
      user("First", "2025-07-14T09:00:00.000Z"),
      { type: "summary", summary: "Middle summary", leafUuid: uuid() },
      user("Second", "2025-07-14T09:10:00.000Z"),
    ]);
    expect(session.turns.map((turn) => turn.createdAt)).toEqual([
      "2025-07-14T09:00:00.000Z", "2025-07-14T09:00:00.000Z", "2025-07-14T09:00:00.000Z", "2025-07-14T09:10:00.000Z",
    ]);
  });
});

describe("Codex sub-agent rollouts", () => {
  function rollout(meta: Record<string, unknown>, model = "gpt-test"): unknown[] {
    const at = "2025-11-23T08:00:00.000Z";
    return [
      { timestamp: at, type: "session_meta", payload: { id: "codex-own", cwd: "/work/x", ...meta } },
      { timestamp: at, type: "turn_context", payload: { cwd: "/work/x", model } },
      { timestamp: at, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Check this" }] } },
    ];
  }

  it("marks the approval reviewer with the conversation it reviewed", () => {
    const session = parse("codex", "rollout-v1", rollout({
      parent_thread_id: "codex-parent", session_id: "codex-parent", source: { subagent: { other: "guardian" } }, thread_source: "guardian_review",
    }, "codex-auto-review"));
    expect(session.ext).toEqual({ rawArtifactId: "artifact", codex: { subagent: "guardian", parentNativeSessionId: "codex-parent" } });
  });

  it("reads a spawned thread's parent and a review run on the reviewer model alone", () => {
    expect(parse("codex", "rollout-v1", rollout({ source: { subagent: { thread_spawn: { parent_thread_id: "codex-parent", depth: 1 } } } })).ext)
      .toEqual({ rawArtifactId: "artifact", codex: { subagent: "thread_spawn", parentNativeSessionId: "codex-parent" } });
    expect(parse("codex", "rollout-v1", rollout({ source: "exec" }, "codex-auto-review")).ext)
      .toEqual({ rawArtifactId: "artifact", codex: { subagent: "guardian" } });
  });

  it("leaves a conversation somebody started alone", () => {
    expect(parse("codex", "rollout-v1", rollout({ source: "exec", thread_source: "user" })).ext).toEqual({ rawArtifactId: "artifact" });
  });
});
