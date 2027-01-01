import { describe, expect, it } from "vitest";
import type { SearchCandidate } from "../src/search/backends.js";
import { BudgetedReranker } from "../src/search/rerank.js";
import { rerankCandidates } from "../src/search/rerank-stage.js";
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

  it("leaves the order alone when the reranker could score nothing", async () => {
    const failing = new BudgetedReranker("fake", () => Promise.reject(new Error("model missing")), { budgetMs: 10_000 });
    expect((await rerankCandidates(failing, "question", list)).map((item) => item.session.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
});
