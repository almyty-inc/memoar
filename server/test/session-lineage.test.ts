import { describe, expect, it } from "vitest";
import { SessionLineage, statedRelation, type LineageRow } from "../src/store/lineage.js";

/*
  Which archived session a sub-agent or a continuation belongs to. Every id
  and path here is made up.
*/

const MACHINE = "0191cafe-0000-7000-8000-00000000aa01";

function row(id: string, overrides: Partial<LineageRow> = {}): LineageRow {
  return {
    id,
    tool: "claude-code",
    machineId: MACHINE,
    workspace: "/work/app",
    nativeSessionId: `native-${id}`,
    createdAt: "2026-07-14T09:00:00.000Z",
    updatedAt: "2026-07-14T10:00:00.000Z",
    ext: null,
    ...overrides,
  };
}

describe("statedRelation", () => {
  it("reads Claude Code subagents, spawned runs, derived parts and bare continuations", () => {
    expect(statedRelation({ claudeCode: { parentNativeSessionId: "p", agentId: "a1" } })).toEqual({ kind: "subagent", parentNativeSessionId: "p" });
    expect(statedRelation({ claudeCode: { spawnedBy: "p" } })).toEqual({ kind: "subagent", parentNativeSessionId: "p" });
    expect(statedRelation({ claudeCode: { derivedFrom: { nativeSessionId: "q", via: "compact" } } })).toEqual({ kind: "continuation", previousNativeSessionId: "q" });
    expect(statedRelation({ claudeCode: { continuation: true } })).toEqual({ kind: "continuation", previousNativeSessionId: null });
  });

  it("reads Codex sub-agent rollouts, with or without a parent", () => {
    expect(statedRelation({ codex: { subagent: "guardian", parentNativeSessionId: "t" } })).toEqual({ kind: "subagent", parentNativeSessionId: "t" });
    expect(statedRelation({ codex: { subagent: "guardian" } })).toEqual({ kind: "subagent", parentNativeSessionId: null });
  });

  it("says nothing for a session of its own", () => {
    expect(statedRelation(null)).toBeNull();
    expect(statedRelation({ rawArtifactId: "x" })).toBeNull();
  });
});

describe("SessionLineage", () => {
  it("files sub-agents under the session that ran them, oldest first, and hides them", () => {
    const lineage = new SessionLineage([
      row("parent"),
      row("late", { createdAt: "2026-07-14T09:40:00.000Z", ext: { claudeCode: { parentNativeSessionId: "native-parent", agentId: "a2" } } }),
      row("early", { createdAt: "2026-07-14T09:10:00.000Z", ext: { claudeCode: { parentNativeSessionId: "native-parent", agentId: "a1" } } }),
      row("review", { tool: "codex", nativeSessionId: "codex-child", ext: { codex: { subagent: "guardian", parentNativeSessionId: "codex-parent" } } }),
      row("codex", { tool: "codex", nativeSessionId: "codex-parent" }),
    ]);
    expect(lineage.subagentsOf("parent")).toEqual(["early", "late"]);
    expect(lineage.parentOf("late")).toBe("parent");
    expect(lineage.subagentsOf("codex")).toEqual(["review"]);
    expect(lineage.hidden().sort()).toEqual(["early", "late", "review"]);
  });

  it("keeps a sub-agent listed while its parent is not archived", () => {
    const lineage = new SessionLineage([
      row("orphan", { ext: { claudeCode: { parentNativeSessionId: "native-missing", agentId: "a1" } } }),
      row("guardian", { tool: "codex", ext: { codex: { subagent: "guardian" } } }),
    ]);
    expect(lineage.hidden()).toEqual([]);
    expect(lineage.parentOf("orphan")).toBeNull();
  });

  it("does not match a parent from another tool with the same native id", () => {
    const lineage = new SessionLineage([
      row("cc", { nativeSessionId: "shared" }),
      row("child", { tool: "codex", ext: { codex: { subagent: "guardian", parentNativeSessionId: "shared" } } }),
    ]);
    expect(lineage.parentOf("child")).toBeNull();
  });

  it("chains a part that names the one before it", () => {
    const lineage = new SessionLineage([
      row("one", { createdAt: "2026-07-14T09:00:00.000Z", updatedAt: "2026-07-14T10:00:00.000Z" }),
      row("two", { createdAt: "2026-07-15T09:00:00.000Z", updatedAt: "2026-07-15T10:00:00.000Z", ext: { claudeCode: { derivedFrom: { nativeSessionId: "native-one", via: "compact" } } } }),
    ]);
    expect(lineage.chainOf("one")).toEqual(["one", "two"]);
    expect(lineage.chainOf("two")).toEqual(["one", "two"]);
    expect(lineage.previousOf("two")).toBe("one");
    expect(lineage.nextOf("one")).toBe("two");
    expect(lineage.hidden()).toEqual(["one"]);
  });

  it("finds the part before a continuation by machine, project and time", () => {
    const continuation = { claudeCode: { continuation: true } };
    const lineage = new SessionLineage([
      row("first", { createdAt: "2026-07-14T08:00:00.000Z", updatedAt: "2026-07-14T09:59:00.000Z" }),
      row("second", { createdAt: "2026-07-14T10:00:00.000Z", updatedAt: "2026-07-14T11:30:00.000Z", ext: continuation }),
      row("third", { createdAt: "2026-07-14T11:31:00.000Z", updatedAt: "2026-07-14T12:00:00.000Z", ext: continuation }),
      // Elsewhere: another project, another machine, too long before.
      row("other-project", { workspace: "/work/other", updatedAt: "2026-07-14T11:30:30.000Z" }),
      row("other-machine", { machineId: "0191cafe-0000-7000-8000-00000000aa02", updatedAt: "2026-07-14T11:30:30.000Z" }),
      row("stale-continuation", { createdAt: "2026-07-20T10:00:00.000Z", updatedAt: "2026-07-20T11:00:00.000Z", ext: continuation }),
    ]);
    expect(lineage.chainOf("second")).toEqual(["first", "second", "third"]);
    expect(lineage.hidden().sort()).toEqual(["first", "second"]);
    expect(lineage.previousOf("stale-continuation"), "nothing ended within a day before it").toBeNull();
  });

  it("never closes a loop, even when two parts name each other", () => {
    const lineage = new SessionLineage([
      row("a", { createdAt: "2026-07-14T09:00:00.000Z", ext: { claudeCode: { derivedFrom: { nativeSessionId: "native-b", via: "compact" } } } }),
      row("b", { createdAt: "2026-07-14T10:00:00.000Z", ext: { claudeCode: { derivedFrom: { nativeSessionId: "native-a", via: "compact" } } } }),
    ]);
    expect(lineage.chainOf("a")).toHaveLength(2);
    expect(lineage.hidden()).toHaveLength(1);
  });
});
