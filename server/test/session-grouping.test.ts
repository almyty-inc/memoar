import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { RawArtifactRecord, TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { IngestPipeline, MemoryObjectStorage } from "../src/ingest.js";
import { SessionsService } from "../src/sessions.js";

/*
  The archive as a reader sees it: when a session happened, one row per
  conversation however often its context ran out, and sub-agents under the
  session that ran them.

  Everything here is generated. No line comes from a real transcript.
*/

const context: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000007a1",
  userId: "0191cafe-0000-7000-8000-0000000007a2",
  scopes: ["ingest:write"],
  authType: "machine",
  machineId: "0191cafe-0000-7000-8000-0000000007a3",
};

/** Uploaded in December, long after any of these conversations happened. */
const CAPTURED = "2026-12-07T11:36:00.000Z";
const CWD = "/work/grouping";

class Archive {
  readonly store = new DevArchiveStore();
  readonly sessions = new SessionsService(this.store);
  private readonly objects = new MemoryObjectStorage();
  private readonly pipeline = new IngestPipeline(this.store, this.objects);
  private uploads = 0;

  async ingest(source: string, lines: readonly unknown[], sourcePath: string): Promise<string> {
    const bytes = Buffer.from(`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await this.objects.put(`raw/${sha256}`, bytes);
    this.uploads += 1;
    const record: RawArtifactRecord = {
      id: `0191cafe-0000-7000-8000-${this.uploads.toString(16).padStart(12, "0")}`, tenantId: context.tenantId, sessionIds: [],
      sha256, size: bytes.byteLength, objectKey: `raw/${sha256}`, status: "stored", source, sourcePath, capturedAt: CAPTURED, diagnostic: null,
    };
    await this.store.saveRawArtifact(context, record);
    const result = await this.pipeline.process(context, sha256);
    expect(result.sessionIds).toHaveLength(1);
    return result.sessionIds[0]!;
  }
}

let uuid = 0;
const nextUuid = () => `0191cafe-0000-7000-8000-${(0x7000 + (uuid += 1)).toString(16).padStart(12, "0")}`;

function claudeLine(sessionId: string, role: "user" | "assistant", text: string, timestamp: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: role, uuid: nextUuid(), parentUuid: null, sessionId, timestamp, cwd: CWD,
    message: role === "user" ? { role, content: text } : { role, model: "claude-test", content: [{ type: "text", text }] },
    ...extra,
  };
}

function codexLines(meta: Record<string, unknown>, model: string, prompt: string, at: string): unknown[] {
  return [
    { timestamp: at, type: "session_meta", payload: { cwd: CWD, ...meta } },
    { timestamp: at, type: "turn_context", payload: { cwd: CWD, model } },
    { timestamp: at, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] } },
    { timestamp: at, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] } },
  ];
}

const PARENT = "0191cafe-0000-7000-8000-0000000071aa";
const CONTINUED = "0191cafe-0000-7000-8000-0000000071bb";

describe("dating, continuing and grouping sessions", () => {
  it("lists one row per conversation, dated by its last turn, with its subagents and compactions", async () => {
    const archive = new Archive();
    const first = await archive.ingest("claude-code", [
      claudeLine(PARENT, "user", "Plan the migration of the billing tables", "2025-07-14T09:00:00.000Z"),
      claudeLine(PARENT, "assistant", "Here is the plan.", "2025-07-14T09:05:00.000Z"),
      // A summary line carries no timestamp. It used to be dated with the capture.
      { type: "summary", summary: "Billing migration plan", leafUuid: "0191cafe-0000-7000-8000-0000000071ff" },
      claudeLine(PARENT, "user", "Go ahead", "2025-07-14T09:20:00.000Z"),
      claudeLine(PARENT, "assistant", "Applied.", "2025-07-14T09:58:00.000Z"),
    ], `/home/dev/.claude/projects/-work-grouping/${PARENT}.jsonl`);
    const subagent = await archive.ingest("claude-code", [
      claudeLine(PARENT, "user", "Search the schema for billing columns", "2025-07-14T09:21:00.000Z", { isSidechain: true, agentId: "a0f1" }),
      claudeLine(PARENT, "assistant", "Found three.", "2025-07-14T09:22:00.000Z", { isSidechain: true, agentId: "a0f1" }),
    ], `/home/dev/.claude/projects/-work-grouping/${PARENT}/subagents/agent-a0f1.jsonl`);
    // The old format: a new transcript that opens with the previous one's summary.
    const second = await archive.ingest("claude-code", [
      claudeLine(CONTINUED, "user", "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion.", "2025-07-14T10:00:00.000Z"),
      claudeLine(CONTINUED, "user", "Now write the rollback script", "2025-07-14T10:01:00.000Z"),
      claudeLine(CONTINUED, "assistant", "Written.", "2025-07-14T10:10:00.000Z"),
    ], `/home/dev/.claude/projects/-work-grouping/${CONTINUED}.jsonl`);
    const codex = await archive.ingest("codex", codexLines({ id: "codex-parent", source: "exec", thread_source: "user" }, "gpt-test", "Fix the flaky test", "2025-11-23T08:00:00.000Z"),
      "/home/dev/.codex/sessions/2025/11/23/rollout-parent.jsonl");
    const review = await archive.ingest("codex", codexLines({
      id: "codex-review", parent_thread_id: "codex-parent", source: { subagent: { other: "guardian" } }, thread_source: "guardian_review",
    }, "codex-auto-review", "The following is the Codex agent history whose request action you are assessing.", "2025-11-23T08:01:00.000Z"),
    "/home/dev/.codex/sessions/2025/11/23/rollout-review.jsonl");

    const list = await archive.sessions.list(context, {});
    const items = list.items as Record<string, unknown>[];
    expect(items.map((item) => item.id), "the earlier part and the sub-agents are not rows of their own").toEqual([codex, second]);
    expect(list.total).toBe(2);

    const continued = items.find((item) => item.id === second)!;
    expect(continued.title, "named by the prompt, not the carried-over summary").toBe("Now write the rollback script");
    expect(continued.updatedAt, "the last turn, not the upload").toBe("2025-07-14T10:10:00.000Z");
    expect(continued.continuesSessionId).toBe(first);
    expect(continued.compactionCount).toBe(1);
    expect(items.find((item) => item.id === codex)!.subagentCount).toBe(1);

    const timeline = await archive.sessions.timeline(context, {});
    expect(timeline.total).toBe(2);
    expect((timeline.groups as { date: string }[]).map((group) => group.date)).toEqual(["2025-11-23", "2025-07-14"]);

    const related = await archive.sessions.related(context, first);
    expect((related.chain as { id: string }[]).map((part) => part.id)).toEqual([first, second]);
    expect((related.subagents as { id: string; parentSessionId: string }[]).map((child) => [child.id, child.parentSessionId])).toEqual([[subagent, first]]);
    expect(((await archive.sessions.related(context, codex)).subagents as { id: string }[]).map((child) => child.id)).toEqual([review]);

    const detail = await archive.sessions.getChunk(context, first);
    const header = detail.session as Record<string, unknown>;
    expect(header.continuedBySessionId).toBe(second);
    expect(header.subagentCount).toBe(1);
    expect(header.createdAt).toBe("2025-07-14T09:00:00.000Z");
    expect(header.updatedAt, "the undated summary does not stretch the session into December").toBe("2025-07-14T09:58:00.000Z");
    // Turns at 0, 5, 5, 20 and 58 minutes: the 38-minute pause is not counted.
    expect(header.durationMinutes).toBe(20);
  });
});
