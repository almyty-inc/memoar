import { describe, expect, it } from "vitest";
import { deciderFromEnv } from "../src/recall/decider-from-env.js";
import { EmbeddingThresholdDecider } from "../src/recall/deciders/embedding-threshold.js";
import { BI_ENCODER_DEFAULTS, LocalEncoderDecider, softmax } from "../src/recall/deciders/local-encoder.js";
import { biEncoderPairs, cosine, crossEncoderPairs, type PairScorer } from "../src/recall/deciders/pair-scorers.js";
import { overlap, RulesDecider, tokens } from "../src/recall/deciders/rules.js";
import { filesIn } from "../src/recall/files.js";
import { CHANGING_STATEMENT, OUTCOME_STATEMENTS, promptHash, ROLE_STATEMENTS } from "../src/recall/questions.js";
import { DeterministicEmbeddingProvider } from "../src/search/embeddings.js";

const spanOf = (text: string) => ({ key: text, text });

/**
 * A pair scorer that answers from a table: the statement a span "is" scores
 * 0.9, everything else 0.1. It stands in for a cross encoder so the decider's
 * own logic is what is under test.
 */
function tableScorer(answers: Record<string, string[]>): PairScorer & { calls: number } {
  const scorer = {
    revision: "table-1",
    calls: 0,
    score(query: string, passages: readonly string[]) {
      scorer.calls += 1;
      return Promise.resolve(passages.map((passage) => ((answers[passage] ?? []).includes(query) ? 0.9 : 0.1)));
    },
  };
  return scorer;
}

describe("rules decider", () => {
  const decider = new RulesDecider();

  it("judges roles and outcomes from cues in several languages", async () => {
    const judged = await decider.judge([
      spanOf("We decided to keep raw artifacts when a parser fails."),
      spanOf("Niemals direkt auf die Produktionsdatenbank schreiben."),
      spanOf("Je préfère des fichiers courts."),
      spanOf("ok, running the build again"),
    ]);
    expect(judged.map((judgment) => judgment.role)).toEqual(["decision", "constraint", "preference", "none"]);
    expect(judged[0]!.outcome).toBe("failed");
    expect(judged[3]!.score).toBe(0);
  });

  it("reads scripts without spaces as character pairs", () => {
    expect(tokens("数据库迁移")).toEqual(new Set(["数据", "据库", "库迁", "迁移"]));
    expect(overlap("数据库迁移失败", "数据库迁移成功")).toBeGreaterThan(0.5);
    expect(overlap("", "anything")).toBe(0);
  });

  it("counts a newer span as replacing an older one only with a change marker", async () => {
    const older = spanOf("The worker uses the nightly queue for backfills.");
    const scores = await decider.supersedes([
      { older, newer: spanOf("The worker no longer uses the nightly queue for backfills.") },
      { older, newer: spanOf("The worker uses the nightly queue for backfills, confirmed.") },
    ]);
    expect(scores[0]).toBeGreaterThanOrEqual(decider.supersedeAt);
    expect(scores[1]).toBe(0);
  });
});

describe("local encoder decider", () => {
  const decision = "the chosen design";
  const chatter = "thanks, looks good";
  const answers = {
    [decision]: [ROLE_STATEMENTS.decision, OUTCOME_STATEMENTS.abandoned, CHANGING_STATEMENT],
    [chatter]: [ROLE_STATEMENTS.none],
  };

  it("answers each typed question with the statement that scores highest", async () => {
    const decider = new LocalEncoderDecider(tableScorer(answers), { temperature: 0.1, minScore: 0.35, changingAt: 0.5, supersedeAt: 0.7 });
    const [kept, dropped] = await decider.judge([spanOf(decision), spanOf(chatter)]);
    expect(kept).toMatchObject({ role: "decision", outcome: "abandoned", changingFacts: true });
    expect(kept!.score).toBeGreaterThan(0.9);
    expect(dropped).toMatchObject({ role: "none", outcome: "open", changingFacts: false });
  });

  it("keeps a span below the role threshold as none", async () => {
    const flat = { revision: "flat", score: (_query: string, passages: readonly string[]) => Promise.resolve(passages.map(() => 0.5)) };
    const decider = new LocalEncoderDecider(flat, { temperature: 0.1, minScore: 0.35, changingAt: 0.5, supersedeAt: 0.7 });
    expect((await decider.judge([spanOf("anything")]))[0]!.role).toBe("none");
    expect(await decider.judge([])).toEqual([]);
  });

  it("asks outcome and change only of candidates", async () => {
    const scorer = tableScorer(answers);
    const decider = new LocalEncoderDecider(scorer, { temperature: 0.1, minScore: 0.35, changingAt: 0.5, supersedeAt: 0.7 });
    await decider.judge([spanOf(chatter)]);
    // Five role questions, then the outcome and change questions over no span.
    expect(scorer.calls).toBe(5 + 4 + 1);
  });

  it("scores relevance and supersession through the pair scorer", async () => {
    const decider = new LocalEncoderDecider(tableScorer({}), { temperature: 0.1, minScore: 0.35, changingAt: 0.5, supersedeAt: 0.7 });
    expect(await decider.relevance("cue", [spanOf("a"), spanOf("b")])).toEqual([0.1, 0.1]);
    expect(await decider.supersedes([{ older: spanOf("a"), newer: spanOf("b") }])).toEqual([0.1]);
    expect(decider.revision).toBe("table-1");
  });

  it("hashes its thresholds into the prompt hash", () => {
    const one = new LocalEncoderDecider(tableScorer({}), BI_ENCODER_DEFAULTS);
    const two = new LocalEncoderDecider(tableScorer({}), { ...BI_ENCODER_DEFAULTS, minScore: 0.5 });
    expect(one.promptHash).not.toBe(two.promptHash);
    expect(promptHash({ b: 1, a: 2 })).toBe(promptHash({ a: 2, b: 1 }));
  });

  it("runs on a bi-encoder and on a batched cross encoder", async () => {
    const embedder = new DeterministicEmbeddingProvider(64);
    const pairs = biEncoderPairs(embedder, "hash-64");
    const [same, other] = await pairs.score("deploy the worker", ["deploy the worker", "bake bread"]);
    expect(same).toBeCloseTo(1, 5);
    expect(other!).toBeLessThan(same!);
    const batches: number[] = [];
    const cross = crossEncoderPairs({ score: (_query, passages) => (batches.push(passages.length), Promise.resolve(passages.map(() => 0.5))) }, "x", 2);
    expect(await cross.score("q", ["a", "b", "c"])).toEqual([0.5, 0.5, 0.5]);
    expect(batches).toEqual([2, 1]);
  });

  it("normalizes a softmax and survives large inputs", () => {
    const shares = softmax([1000, 1000, 0], 1);
    expect(shares[0]).toBeCloseTo(0.5, 5);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 9);
    expect(cosine([1, 0], [0, 0])).toBe(0);
  });
});

describe("embedding threshold decider", () => {
  const decider = new EmbeddingThresholdDecider(new DeterministicEmbeddingProvider(128), "hash-128");

  it("keeps every span and labels it by the nearest statement", async () => {
    const judged = await decider.judge([spanOf(ROLE_STATEMENTS.constraint), spanOf("zzz qqq")]);
    expect(judged[0]!.role).toBe("constraint");
    expect(judged.every((judgment) => judgment.role !== "none")).toBe(true);
  });

  it("answers relevance and supersession with the cosine", async () => {
    const [same, other] = await decider.relevance("raw artifacts are kept", [spanOf("raw artifacts are kept"), spanOf("unrelated words here")]);
    expect(same).toBeCloseTo(1, 5);
    expect(other!).toBeLessThan(0.5);
    const [duplicate] = await decider.supersedes([{ older: spanOf("use the queue"), newer: spanOf("use the queue") }]);
    expect(duplicate).toBeGreaterThanOrEqual(decider.supersedeAt);
  });
});

describe("file names in a span", () => {
  it("finds paths in order, once each, in any script", () => {
    expect(filesIn("Edit server/src/recall/files.ts then read ./docs/architektur/übersicht.md and server/src/recall/files.ts."))
      .toEqual(["server/src/recall/files.ts", "./docs/architektur/übersicht.md"]);
  });

  it("leaves out URLs, bare words and version numbers", () => {
    expect(filesIn("see https://example.invalid/a/b.html and README and v1/0.5.3")).toEqual([]);
  });
});

describe("decider from the environment", () => {
  it("is off unless asked for", () => {
    expect(deciderFromEnv({})).toBeNull();
    expect(deciderFromEnv({ MEMOAR_RECALL_DECIDER: "rules" })?.mechanism).toBe("rules");
  });

  it("builds the baseline on the search embedder", () => {
    const decider = deciderFromEnv({ MEMOAR_RECALL_DECIDER: "embedding-threshold" }, new DeterministicEmbeddingProvider(32));
    expect(decider?.mechanism).toBe("embedding-threshold");
    expect(() => deciderFromEnv({ MEMOAR_RECALL_DECIDER: "embedding-threshold" }, null)).toThrow(/MEMOAR_EMBEDDINGS_PROVIDER/u);
  });

  it("needs an operator-provided directory and a pinned model for the local encoder", () => {
    expect(() => deciderFromEnv({ MEMOAR_RECALL_DECIDER: "local-encoder", MEMOAR_RECALL_MODEL: "mmarco-minilm" })).toThrow(/MEMOAR_RECALL_MODEL_DIR/u);
    expect(() => deciderFromEnv({ MEMOAR_RECALL_DECIDER: "local-encoder", MEMOAR_RECALL_MODEL_DIR: "/nowhere" })).toThrow(/Unknown MEMOAR_RECALL_MODEL/u);
    expect(() => deciderFromEnv({ MEMOAR_RECALL_DECIDER: "local-encoder", MEMOAR_RECALL_MODEL: "mmarco-minilm", MEMOAR_RECALL_MODEL_DIR: "/nowhere" })).toThrow();
    expect(() => deciderFromEnv({ MEMOAR_RECALL_DECIDER: "oracle" })).toThrow(/Unknown MEMOAR_RECALL_DECIDER/u);
  });
});
