import { describe, expect, it } from "vitest";
import type { ContentBlock, Turn } from "../libs/canonical/src/generated.js";
import { activeMinutes, activity, digestTurn, statsFromDigests } from "../src/store/session-stats.js";
import { headerOf } from "../src/store/session-header.js";

let nextId = 0;
function id(): string {
  nextId += 1;
  return `0191cafe-0000-7000-8000-${nextId.toString(16).padStart(12, "0")}`;
}

function turn(role: Turn["role"], createdAt: string, blocks: Omit<ContentBlock, "id">[], extra: Partial<Turn> = {}): Turn {
  return { id: id(), ordinal: nextId, parentId: null, role, createdAt, blocks: blocks.map((block) => ({ id: id(), ...block })), ...extra };
}

function stats(turns: Turn[]) {
  return statsFromDigests(turns.map(digestTurn));
}

describe("session stats", () => {
  it("counts a compaction note as a compaction, not as a prompt", () => {
    const result = stats([
      turn("user", "2026-08-01T10:00:00.000Z", [{ kind: "text", text: "Fix the parser" }]),
      turn("user", "2026-08-01T10:01:00.000Z", [{ kind: "text", text: "This session is being continued from a previous conversation that ran out of context." }]),
      turn("system", "2026-08-01T10:02:00.000Z", [{ kind: "system", text: "Context COMPACTED" }]),
      turn("user", "2026-08-01T10:03:00.000Z", [{ kind: "text", text: "   \n\t" }]),
      turn("assistant", "2026-08-01T10:04:00.000Z", [{ kind: "text", text: "Done." }]),
    ]);
    expect(result.compactions).toBe(2);
    expect(result.userPrompts).toBe(1);
    expect(result.turns).toBe(5);
  });

  it("leaves a long pause out of active time but not out of the span", () => {
    const result = stats([
      turn("user", "2026-08-01T10:00:00.000Z", [{ kind: "text", text: "a" }]),
      turn("assistant", "2026-08-01T10:10:00.000Z", [{ kind: "text", text: "b" }]),
      turn("user", "2026-08-01T10:40:00.000Z", [{ kind: "text", text: "c" }]),
      turn("assistant", "2026-08-01T12:40:00.000Z", [{ kind: "text", text: "d" }]),
      turn("user", "2026-08-01T12:45:30.000Z", [{ kind: "text", text: "e" }]),
    ]);
    // 10 + 30 (exactly the list's threshold counts) + 5.5, and the two hours are left out.
    expect(result.activeMinutes).toBe(46);
    expect(result.spanMinutes).toBe(166);
    expect(result.firstTurnAt).toBe("2026-08-01T10:00:00.000Z");
    expect(result.lastTurnAt).toBe("2026-08-01T12:45:30.000Z");
  });

  it("agrees with the list row on active time and on compaction markers", () => {
    const turns = [
      turn("user", "2026-08-01T10:00:00.000Z", [{ kind: "text", text: "a" }]),
      turn("system", "2026-08-01T10:20:00.000Z", [{ kind: "system", name: "compact_boundary", text: "" }]),
      turn("assistant", "2026-08-01T11:20:00.000Z", [{ kind: "text", text: "b" }]),
    ];
    const header = headerOf({ turns } as unknown as Parameters<typeof headerOf>[0]);
    const result = stats(turns);
    expect(result.activeMinutes).toBe(Math.round(header.activeSeconds / 60));
    expect(result.activeMinutes).toBe(20);
    expect(result.compactions).toBe(header.compactions);
    expect(result.compactions).toBe(1);
  });

  it("sorts timestamps before measuring, whatever order the turns arrive in", () => {
    expect(activeMinutes([0, 60_000, 120_000])).toBe(2);
    const result = stats([
      turn("user", "2026-08-01T10:05:00.000Z", [{ kind: "text", text: "late" }]),
      turn("user", "2026-08-01T10:00:00.000Z", [{ kind: "text", text: "early" }]),
    ]);
    expect(result.firstTurnAt).toBe("2026-08-01T10:00:00.000Z");
    expect(result.activeMinutes).toBe(5);
  });

  it("spreads turns over 24 buckets, the last turn in the last bucket", () => {
    const start = Date.parse("2026-08-01T00:00:00.000Z");
    const hour = 3_600_000;
    const buckets = activity([start, start + hour / 2, start + 12 * hour, start + 23 * hour + 1, start + 24 * hour]);
    expect(buckets).toHaveLength(24);
    expect(buckets[0]).toBe(2);
    expect(buckets[12]).toBe(1);
    expect(buckets[23]).toBe(2);
    expect(buckets.reduce((sum, value) => sum + value, 0)).toBe(5);
  });

  it("puts every turn of a single instant in the first bucket, and none anywhere for no turns", () => {
    expect(activity([5, 5, 5])[0]).toBe(3);
    expect(activity([])).toEqual(new Array<number>(24).fill(0));
    const empty = stats([]);
    expect(empty).toMatchObject({ turns: 0, firstTurnAt: null, lastTurnAt: null, spanMinutes: 0, activeMinutes: 0 });
  });

  it("counts distinct files written by tool calls and diffs, and every tool call", () => {
    const result = stats([
      turn("assistant", "2026-08-01T10:00:00.000Z", [
        { kind: "tool_call", name: "Edit", data: { file_path: "/repo/a.ts" } },
        { kind: "tool_call", name: "write_file", data: { path: "/repo/b.ts" } },
        { kind: "tool_call", name: "MultiEdit", data: { file_path: "", filePath: "/repo/c.ts" } },
        { kind: "tool_call", name: "str_replace_editor", data: { target_file: "/repo/a.ts" } },
        { kind: "tool_call", name: "Read", data: { file_path: "/repo/read-only.ts" } },
        { kind: "tool_call", name: "Edit", data: { file_path: 42 } },
        { kind: "tool_call", name: "Bash", data: { command: "ls" } },
        { kind: "diff", text: "@@", data: { path: "/repo/d.ts" } },
        { kind: "diff", text: "@@", data: { path: "/repo/b.ts" } },
      ]),
    ]);
    expect(result.toolCalls).toBe(7);
    expect(result.filesTouched).toBe(4);
  });

  it("sums tokens and keeps models in order of first appearance", () => {
    const result = stats([
      turn("assistant", "2026-08-01T10:00:00.000Z", [], { model: "gpt-5", tokens: { input: 10, output: 5, cacheRead: 100 } }),
      turn("assistant", "2026-08-01T10:01:00.000Z", [], { model: "claude-opus", tokens: { input: 1, output: 2 } }),
      turn("assistant", "2026-08-01T10:02:00.000Z", [], { model: "gpt-5" }),
    ]);
    expect(result.tokens).toEqual({ input: 11, output: 7, cacheRead: 100 });
    expect(result.models).toEqual(["gpt-5", "claude-opus"]);
  });
});
