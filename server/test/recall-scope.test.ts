import { describe, expect, it } from "vitest";
import { DEFAULT_SCOPE, escalate, repoKey, resolveScope, scopeProblems, startTier, tiersToTry, type ScopeTier } from "../src/recall/scope.js";

const item = (score: number, tokens = 100) => ({ score, tokens });

describe("scope tiers", () => {
  it("starts web chats at the archive tier and workspaces at the workspace tier", () => {
    expect(startTier("/memoar/no-workspace")).toBe("archive");
    expect(startTier("/memoar/imports")).toBe("archive");
    expect(startTier("/work/project")).toBe("workspace");
  });

  it("derives one repository key for a checkout, its worktrees and both remote forms", () => {
    expect(repoKey({ path: "/work/app", gitRemote: "git@example.invalid:Team/app.git" }))
      .toBe(repoKey({ path: "/elsewhere", gitRemote: "https://user@Example.invalid/Team/app/" }));
    expect(repoKey({ path: "/work/app", gitRemote: "ssh://git@example.invalid:2222/Team/app.git" })).toBe("remote:example.invalid:2222/Team/app");
    expect(repoKey({ path: "/work/app/.claude/worktrees/feature-x" })).toBe("path:/work/app");
    expect(repoKey({ path: "/work/app/.tool/worktrees/dexter/" })).toBe("path:/work/app");
    expect(repoKey({ path: "/work/app" })).toBe("path:/work/app");
    expect(repoKey({ path: "/memoar/no-workspace" })).toBeNull();
  });

  it("tries tiers up to the ceiling, escalating only when allowed", () => {
    expect(tiersToTry(DEFAULT_SCOPE, "workspace")).toEqual(["workspace", "related", "archive"]);
    expect(tiersToTry({ ...DEFAULT_SCOPE, max: "related" }, "workspace")).toEqual(["workspace", "related"]);
    expect(tiersToTry({ ...DEFAULT_SCOPE, escalate: false }, "workspace")).toEqual(["workspace"]);
    expect(tiersToTry(DEFAULT_SCOPE, "archive")).toEqual(["archive"]);
    // A tenant that keeps recall to workspaces gets none for web chats.
    expect(tiersToTry({ ...DEFAULT_SCOPE, max: "workspace" }, "archive")).toEqual([]);
  });

  it("widens on explicit request, but never beyond requestMax", () => {
    const narrow = { ...DEFAULT_SCOPE, max: "workspace" as ScopeTier, escalate: false };
    expect(tiersToTry(narrow, "workspace", "archive")).toEqual(["workspace", "related", "archive"]);
    expect(tiersToTry({ ...narrow, requestMax: "related" }, "workspace", "archive")).toEqual(["workspace", "related"]);
    expect(tiersToTry({ ...narrow, requestMax: "workspace" }, "archive", "archive")).toEqual([]);
  });

  it("applies the most specific override last", () => {
    const resolved = resolveScope(DEFAULT_SCOPE, [
      { workspace: "/work/app", machineId: "m1", scope: { max: "workspace" } },
      { machineId: "m1", scope: { max: "related", minScoreByTier: { ...DEFAULT_SCOPE.minScoreByTier, archive: 0.9 } } },
      { workspace: "/work/other", scope: { escalate: false } },
    ], "m1", "/work/app");
    expect(resolved).toMatchObject({ max: "workspace", escalate: true });
    expect(resolved.minScoreByTier.archive).toBe(0.9);
    expect(resolveScope(DEFAULT_SCOPE, [], null, "/x")).toEqual(DEFAULT_SCOPE);
  });

  it("rejects scores that loosen as the scope widens, and shares over the budget", () => {
    expect(scopeProblems(DEFAULT_SCOPE)).toEqual([]);
    expect(scopeProblems({ ...DEFAULT_SCOPE, minScoreByTier: { workspace: 0.8, related: 0.6, archive: 0.9 } })).toHaveLength(1);
    expect(scopeProblems({ ...DEFAULT_SCOPE, budgetShareByTier: { workspace: 0.8, related: 0.3, archive: 0.2 } })).toHaveLength(1);
    expect(scopeProblems({ ...DEFAULT_SCOPE, minScoreByTier: { workspace: -1, related: 0.6, archive: 0.7 } })).not.toEqual([]);
  });
});

describe("escalation", () => {
  const budget = 400;

  it("stays in the narrowest tier when it fills its share", async () => {
    const result = await escalate(["workspace", "related", "archive"], DEFAULT_SCOPE, budget, 3, (tier) =>
      Promise.resolve(tier === "workspace" ? [item(0.9), item(0.8), item(0.7)] : [item(0.99)]));
    expect(result.firedTier).toBe("workspace");
    expect(result.tried).toEqual(["workspace"]);
    expect(result.items.map((entry) => entry.tier)).toEqual(["workspace", "workspace"]);
  });

  it("moves on when a tier abstains, against the wider tier's stricter threshold", async () => {
    const result = await escalate(["workspace", "related", "archive"], DEFAULT_SCOPE, budget, 3, (tier) =>
      Promise.resolve({ workspace: [item(0.4)], related: [item(0.65)], archive: [item(0.75), item(0.69)] }[tier]));
    expect(result.tried).toEqual(["workspace", "related", "archive"]);
    expect(result.firedTier).toBe("related");
    expect(result.items.map((entry) => `${entry.tier}:${entry.score}`)).toEqual(["related:0.65", "archive:0.75"]);
  });

  it("abstains when no tier reaches its threshold", async () => {
    const result = await escalate(["archive"], DEFAULT_SCOPE, budget, 3, () => Promise.resolve([item(0.5)]));
    expect(result).toEqual({ firedTier: null, tried: ["archive"], items: [] });
  });

  it("gives a lone tier the whole budget", async () => {
    const result = await escalate(["archive"], DEFAULT_SCOPE, budget, 3, () => Promise.resolve([item(0.9), item(0.8), item(0.75)]));
    expect(result.items).toHaveLength(3);
  });
});
