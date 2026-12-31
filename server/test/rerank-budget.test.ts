import { describe, expect, it } from "vitest";
import { BudgetedReranker, type PairScorer } from "../src/search/rerank.js";

const candidates = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => ({ id, text: `text ${id}` }));
// Scores rise towards the end of the alphabet, so a full rerank reverses the list.
const score = (text: string) => text.charCodeAt(text.length - 1);

function clocked(msPerPair: number) {
  let now = 0;
  const calls: number[] = [];
  const scorer: PairScorer = (_query, passages) => {
    calls.push(passages.length);
    now += msPerPair * passages.length;
    return Promise.resolve(passages.map(score));
  };
  return { scorer, calls, now: () => now, advance: (ms: number) => { now += ms; } };
}

describe("BudgetedReranker", () => {
  it("reranks every candidate when the budget allows", async () => {
    const clock = clocked(1);
    const reranker = new BudgetedReranker("test", clock.scorer, { budgetMs: 300, chunk: 3, now: clock.now });
    const outcome = await reranker.rerank("q", candidates);
    expect(outcome.order).toEqual(["h", "g", "f", "e", "d", "c", "b", "a"]);
    expect(outcome).toMatchObject({ scored: 8, skipped: undefined });
    expect(outcome.scores.get("h")).toBe(score("text h"));
    expect(clock.calls).toEqual([3, 3, 2]);
    expect(reranker.pairCostMs).toBeCloseTo(1);
  });

  it("scores only the leading candidates the budget affords and keeps the tail in order", async () => {
    const clock = clocked(40);
    const reranker = new BudgetedReranker("test", clock.scorer, { budgetMs: 200, chunk: 2, minPairs: 2, now: clock.now });
    const first = await reranker.rerank("q", candidates);
    // Unknown cost: one chunk of two (80 ms), then two more chunks fit in 200 ms.
    expect(first.scored).toBe(4);
    expect(first.order).toEqual(["d", "c", "b", "a", "e", "f", "g", "h"]);
    expect(first.skipped).toBe("budget");
    const second = await reranker.rerank("q", candidates);
    // Learned 40 ms per pair: five pairs fit in 200 ms, scored as 2 + 2 + 1.
    expect(second.scored).toBe(5);
    expect(second.order.slice(5)).toEqual(["f", "g", "h"]);
  });

  it("skips reranking when even the minimum would overrun, then recovers", async () => {
    const clock = clocked(200);
    const reranker = new BudgetedReranker("test", clock.scorer, { budgetMs: 300, chunk: 3, minPairs: 3, now: clock.now });
    await reranker.rerank("q", candidates);
    expect(reranker.pairCostMs).toBe(200);
    const skipped = await reranker.rerank("q", candidates);
    expect(skipped).toMatchObject({ scored: 0, skipped: "budget", order: candidates.map((c) => c.id) });
    for (let i = 0; i < 20; i++) await reranker.rerank("q", candidates);
    // Each skip forgets part of the slow estimate, so reranking runs again.
    expect(reranker.pairCostMs!).toBeLessThan(200);
  });

  it("returns the input order when the model fails", async () => {
    const reranker = new BudgetedReranker("test", () => Promise.reject(new Error("boom")));
    const outcome = await reranker.rerank("q", candidates);
    expect(outcome).toMatchObject({ scored: 0, skipped: "error", order: candidates.map((c) => c.id) });
  });

  it("never waits for the model to load", async () => {
    let release: () => void = () => undefined;
    const loading = new Promise<void>((resolve) => { release = resolve; });
    const clock = clocked(1);
    const reranker = new BudgetedReranker("test", clock.scorer, { now: clock.now, load: () => loading });
    expect((await reranker.rerank("q", candidates)).skipped).toBe("busy");
    release();
    await reranker.warm();
    expect((await reranker.rerank("q", candidates)).scored).toBe(8);
  });

  it("retries a failed load on the next warm", async () => {
    let attempts = 0;
    const reranker = new BudgetedReranker("test", (_q, passages) => Promise.resolve(passages.map(() => 0)), {
      load: () => (++attempts === 1 ? Promise.reject(new Error("checksum")) : Promise.resolve()),
    });
    await expect(reranker.warm()).rejects.toThrow("checksum");
    await expect(reranker.warm()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });

  it("runs one call at a time and counts the wait against the budget", async () => {
    const clock = clocked(150);
    const reranker = new BudgetedReranker("test", clock.scorer, { budgetMs: 300, chunk: 2, minPairs: 1, now: clock.now });
    const [first, second] = await Promise.all([reranker.rerank("q", candidates), reranker.rerank("q", candidates)]);
    expect(first.scored).toBe(2);
    // The second call started at t=0 and waited out the first one's 300 ms.
    expect(second).toMatchObject({ scored: 0, skipped: "busy" });
  });

  it("handles an empty candidate list", async () => {
    const reranker = new BudgetedReranker("test", () => Promise.resolve([]));
    expect(await reranker.rerank("q", [])).toMatchObject({ order: [], scored: 0, skipped: undefined });
  });
});
