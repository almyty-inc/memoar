import { describe, expect, it } from "vitest";
import type { SearchCandidate } from "../src/search/backends.js";
import { BudgetedReranker } from "../src/search/rerank.js";
import { registry } from "../src/metrics/metrics.registry.js";
import { RERANK_DEPTH, rerankCandidates, rerankDepth, rerankOutcomeLabel } from "../src/search/rerank-stage.js";
import { TEST_SESSION } from "./fixtures/archive.js";

const candidate = (id: string, highlight: string): SearchCandidate => ({ session: { ...TEST_SESSION, id, title: id }, score: 1, highlight });
const list = ["a", "b", "c", "d", "e"].map((id) => candidate(id, id === "d" ? "the answer" : "noise"));

describe("reranking the leading results", () => {
  it("fuses the cross encoder's order with the first stage's, so a strong passage rises without upending the rest", async () => {
    const reranker = new BudgetedReranker("fake", (_query, passages) => Promise.resolve(passages.map((text) => (text.includes("answer") ? 10 : 0))), { budgetMs: 10_000 });
    const order = (await rerankCandidates(reranker, "question", list)).map((item) => item.session.id);
    expect(order[0]).toBe("a");
    expect(order.indexOf("d")).toBeLessThan(3);
    expect([...order].sort()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("offers only the reranker's depth and keeps everything below it in place", async () => {
    const seen: number[] = [];
    // The encoder reverses the head. Fused with the first stage, the ends tie
    // and keep their first-stage order, and the middle one drops behind them.
    const reranker = new BudgetedReranker("fake", (_query, passages) => {
      seen.push(passages.length);
      return Promise.resolve(passages.map((_, index) => index));
    }, { budgetMs: 10_000, depth: 3 });
    expect(rerankDepth(reranker)).toBe(3);
    expect(rerankDepth({ name: "plain", rerank: reranker.rerank.bind(reranker) })).toBe(RERANK_DEPTH);
    expect((await rerankCandidates(reranker, "question", list)).map((item) => item.session.id)).toEqual(["a", "c", "b", "d", "e"]);
    expect(seen).toEqual([3]);
  });

  it("leaves the order alone when the reranker could score nothing", async () => {
    const failing = new BudgetedReranker("fake", () => Promise.reject(new Error("model missing")), { budgetMs: 10_000 });
    expect((await rerankCandidates(failing, "question", list)).map((item) => item.session.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("counts each call as full, partial or skipped with its reason", async () => {
    const outcome = (scored: number, skipped?: "budget" | "busy" | "error") => ({ order: [], scores: new Map(), scored, skipped });
    expect(rerankOutcomeLabel(outcome(5), 5)).toBe("full");
    expect(rerankOutcomeLabel(outcome(3, "budget"), 5)).toBe("partial");
    expect(rerankOutcomeLabel(outcome(0, "busy"), 5)).toBe("busy");
    expect(rerankOutcomeLabel(outcome(0, "error"), 5)).toBe("error");
    expect(rerankOutcomeLabel(outcome(0), 5)).toBe("budget");
    const reranker = new BudgetedReranker("fake", (_query, passages) => Promise.resolve(passages.map(() => 1)), { budgetMs: 10_000 });
    await rerankCandidates(reranker, "question", list);
    const metrics = await registry.getSingleMetricAsString("memoar_search_rerank_total");
    expect(metrics).toMatch(/outcome="full"\} [1-9]/u);
  });
});
