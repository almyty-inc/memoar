import { describe, expect, it } from "vitest";
import type { StoredSession } from "./eval/recall-replay/archive.js";
import { poolFor, promptsOf, samplePrompts, SAME_SESSION_GAP, seededShuffle, spansOf, type ReplayPrompt, type ReplaySpan } from "./eval/recall-replay/corpus.js";
import { brierScore, cacheImpact, expectedCalibrationError, labelKey, percentile, summarize, type PromptOutcome } from "./eval/recall-replay/metrics.js";
import { deciderReport, markdownTable } from "./eval/recall-replay/report.js";
import { excerpt, pack, PACK_BUDGET_TOKENS, thresholdForFireRate, tokenEstimate } from "./eval/recall-replay/select.js";
import { parseCsv, toCsv } from "./eval/recall-replay/sheet.js";
import { summarizeTiers } from "./eval/recall-replay/tiered-report.js";
import { poolsByTier, tieredOutcome, tierScope } from "./eval/recall-replay/tiers.js";

const item = (key: string, score: number, tokens = 100) => ({ key, score, tokens });
const outcome = (promptId: string, pack: ReturnType<typeof item>[], ranked = pack, latencyMs = 10): PromptOutcome =>
  ({ promptId, fired: pack.length > 0, pack, ranked, latencyMs });

describe("replay metrics", () => {
  const labels = new Map([
    [labelKey("p1", "a"), true], [labelKey("p1", "b"), false],
    [labelKey("p2", "c"), false],
    [labelKey("p3", "d"), true], [labelKey("p3", "e"), true],
  ]);

  it("counts precision over fires and recall over prompts with a helpful item", () => {
    const summary = summarize([
      outcome("p1", [item("a", 0.9), item("b", 0.8)]),
      outcome("p2", [item("c", 0.7)]),
      outcome("p3", [], [item("d", 0.2)]),
    ], labels);
    expect(summary).toMatchObject({ prompts: 3, fires: 2, usefulFires: 1, precision: 0.5, recall: 0.5, missed: 1, tokensPerFire: 150 });
    // p1's useful item is its top item, so removing it leaves nothing useful.
    expect(summary.survivesTopRemoval).toBe(0);
    expect(summary.labelledItems).toBe(4);
  });

  it("measures calibration and percentiles", () => {
    expect(brierScore([{ score: 1, label: true }, { score: 0, label: false }])).toBe(0);
    expect(brierScore([{ score: 1, label: false }])).toBe(1);
    expect(expectedCalibrationError([{ score: 0.9, label: true }, { score: 0.9, label: false }])).toBeCloseTo(0.4, 9);
    expect(Number.isNaN(expectedCalibrationError([]))).toBe(true);
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4, 100], 0.95)).toBe(100);
  });

  it("charges only the pack's own tokens to the cache", () => {
    expect(cacheImpact([outcome("p1", [item("a", 1, 120)]), outcome("p2", [])])).toEqual({
      prefixInvalidations: 0, addedInputTokens: 120, addedCacheWriteTokens: 120, addedTokensPerPrompt: 60,
    });
  });
});

describe("replay packing", () => {
  it("fires at the threshold and packs best first under the budget", () => {
    const ranked = [item("a", 0.9, 200), item("b", 0.8, 200), item("c", 0.7, 100), item("d", 0.2, 10)];
    const packed = pack("p", ranked, 0.5, 3);
    expect(packed.pack.map((entry) => entry.key)).toEqual(["a", "c"]);
    expect(packed.pack.reduce((sum, entry) => sum + entry.tokens, 0)).toBeLessThanOrEqual(PACK_BUDGET_TOKENS);
    expect(pack("p", ranked, 0.95, 3).fired).toBe(false);
  });

  it("matches a fire rate with a quantile of top scores", () => {
    expect(thresholdForFireRate([0.1, 0.9, 0.5, 0.7], 0.5)).toBe(0.7);
    expect(thresholdForFireRate([], 0.5)).toBe(Number.POSITIVE_INFINITY);
  });

  it("cuts a verbatim window around the line that shares most words with the cue", () => {
    const text = ["alpha filler line", "the queue deadlocked under load", "omega filler line"].join("\n").repeat(30);
    const cut = excerpt("why did the queue deadlock", text, 80);
    expect(text).toContain(cut);
    expect(cut).toContain("queue deadlocked");
    expect(cut.length).toBeLessThanOrEqual(80);
    expect(excerpt("x", "short")).toBe("short");
    expect(tokenEstimate("abcdefgh")).toBe(2);
  });
});

describe("replay corpus", () => {
  const session: StoredSession = {
    id: "s1", workspace: "/workspace/synthetic", createdAt: "2026-10-01T09:00:00.000Z", updatedAt: "2026-10-01T10:00:00.000Z",
    redactionStatus: "clear", turnCount: 4, source: "synthetic", title: "Synthetic",
    turns: [
      { ordinal: 0, role: "user", createdAt: "2026-10-01T09:00:00.000Z", blocks: [{ kind: "text", text: "Please decide how uploads retry after a network failure." }] },
      { ordinal: 1, role: "assistant", createdAt: "2026-10-01T09:01:00.000Z", blocks: [{ kind: "text", text: "We decided to retry with backoff." }] },
      { ordinal: 2, role: "user", createdAt: "2026-10-01T09:02:00.000Z", blocks: [{ kind: "text", text: "<command-name>/clear</command-name> harness text that is long enough" }] },
      { ordinal: 3, role: "user", createdAt: "2026-10-01T09:03:00.000Z", blocks: [{ kind: "text", text: "short" }] },
    ],
  };

  it("builds spans with the server's passage builder and keeps only people's prompts", () => {
    const spans = spansOf(session);
    expect(spans.length).toBeGreaterThan(0);
    expect(spans[0]).toMatchObject({ sessionId: "s1", turnStart: 0 });
    expect(spans[0]!.writtenAt).toBe(session.turns.find((turn) => turn.ordinal === spans[0]!.turnEnd)!.createdAt);
    const prompts = promptsOf(session);
    expect(prompts.map((prompt) => prompt.turn)).toEqual([0]);
    expect(prompts[0]!.after).toContain("retry with backoff");
  });

  it("pools only earlier spans of the workspace, and of the same session only those out of context", () => {
    const prompt: ReplayPrompt = { id: "p", sessionId: "s1", workspace: "/w", branch: null, turn: 1_000, at: "2026-10-02T00:00:00.000Z", text: "q", after: "" };
    const span = (sessionId: string, turnEnd: number, writtenAt: string, workspace = "/w"): ReplaySpan =>
      ({ key: `${sessionId}${turnEnd}${workspace}`, sessionId, workspace, branch: null, ordinal: 1, turnStart: turnEnd, turnEnd, text: "t", writtenAt });
    const pool = poolFor(prompt, [
      span("s1", 1_000 - SAME_SESSION_GAP, "2026-10-01T00:00:00.000Z"),
      span("s1", 900, "2026-10-01T00:00:00.000Z"),
      span("s2", 5, "2026-10-01T00:00:00.000Z"),
      span("s2", 6, "2026-10-03T00:00:00.000Z"),
      span("s3", 5, "2026-10-01T00:00:00.000Z", "/other"),
    ]);
    expect(pool.map((entry) => `${entry.sessionId}:${entry.turnEnd}`)).toEqual([`s1:${1_000 - SAME_SESSION_GAP}`, "s2:5"]);
    expect(samplePrompts([prompt], [], 5, 1)).toEqual([]);
  });

  it("shuffles the same way for the same seed", () => {
    expect(seededShuffle([1, 2, 3, 4, 5], 3)).toEqual(seededShuffle([1, 2, 3, 4, 5], 3));
    expect(seededShuffle([1, 2, 3, 4, 5], 3).sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("replay sheet and report", () => {
  it("round-trips CSV with quotes, commas and newlines", () => {
    const text = toCsv(["a", "b"], [["x, \"y\"\nz", 1], ["", true]]);
    expect(parseCsv(text)).toEqual([{ a: "x, \"y\"\nz", b: "1" }, { a: "", b: "true" }]);
  });

  it("reports aggregate numbers only", () => {
    const scores = [
      { promptId: "p1", poolSize: 9, rankable: 5, latencyMs: 4, items: [{ key: "a", score: 0.9, excerpt: "e", sessionId: "s", turnStart: 0, turnEnd: 0, writtenAt: "", role: "fact", outcome: "open", staleAtPrompt: false }] },
      { promptId: "p2", poolSize: 9, rankable: 3, latencyMs: 6, items: [] },
    ];
    const report = deciderReport(scores, { items: new Map([[labelKey("p1", "a"), true]]), omissionHurt: new Set(["p2"]), source: "synthetic" });
    expect(report.byRate["0.5"]).toMatchObject({ fires: 1, precision: 1 });
    expect(report.omissionHurtMissed).toBe(1);
    expect(markdownTable({ synthetic: report })).toContain("| synthetic | 0.5 | 1/2 | 1.00 |");
  });
});

describe("replay scope tiers", () => {
  const span = (key: string, sessionId: string, workspace: string, writtenAt: string, turnEnd = 0): ReplaySpan =>
    ({ key, sessionId, workspace, branch: null, ordinal: 1, turnStart: turnEnd, turnEnd, text: "t", writtenAt });
  const prompt = (workspace: string): ReplayPrompt => ({ id: "p", sessionId: "s0", workspace, branch: null, turn: 5, at: "2026-10-05T00:00:00.000Z", text: "q", after: "" });
  const spans = [
    span("own", "s1", "/work/app", "2026-10-01T00:00:00.000Z"),
    span("tree", "s2", "/work/app/.claude/worktrees/x", "2026-10-01T00:00:00.000Z"),
    span("chat", "s3", "/memoar/no-workspace", "2026-10-01T00:00:00.000Z"),
    span("other", "s4", "/work/other", "2026-10-01T00:00:00.000Z"),
    span("later", "s5", "/work/app", "2026-10-09T00:00:00.000Z"),
  ];

  it("puts each earlier span in the narrowest tier that reaches it", () => {
    const pools = poolsByTier(prompt("/work/app"), spans);
    expect(pools.workspace.map((entry) => entry.key)).toEqual(["own"]);
    expect(pools.related.map((entry) => entry.key)).toEqual(["tree"]);
    expect(pools.archive.map((entry) => entry.key).sort()).toEqual(["chat", "other"]);
  });

  it("gives a prompt without a workspace only the archive tier", () => {
    const pools = poolsByTier(prompt("/memoar/no-workspace"), spans);
    expect(pools.workspace).toEqual([]);
    expect(pools.related).toEqual([]);
    expect(pools.archive.map((entry) => entry.key).sort()).toEqual(["chat", "other", "own", "tree"]);
  });

  it("escalates past an abstaining tier and counts it per tier", async () => {
    const scored = (score: number, key: string) => ({ promptId: "p", poolSize: 1, rankable: 1, latencyMs: 1, items: [{ key, score, excerpt: "e", sessionId: "s", turnStart: 0, turnEnd: 0, writtenAt: "", role: "fact", outcome: "open", staleAtPrompt: false }] });
    const scope = tierScope(0.5, 0.1);
    const outcome = await tieredOutcome("p", "workspace", { workspace: scored(0.4, "a"), related: undefined, archive: scored(0.75, "b") }, scope);
    expect(outcome).toMatchObject({ firedTier: "archive", tried: ["workspace", "related", "archive"] });
    const summary = summarizeTiers([outcome], new Map([[labelKey("p", "b"), true]]), scope.minScoreByTier);
    expect(summary).toMatchObject({ fires: 1, precision: 1, escalated: 1 });
    expect(summary.firedByTier.archive).toBe(1);
    expect(summary.helpfulItemsByTier.archive).toBe(1);
  });
});
