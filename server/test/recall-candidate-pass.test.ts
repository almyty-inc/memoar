import { describe, expect, it } from "vitest";
import { CandidatePass } from "../src/recall/candidate-pass.js";
import { RulesDecider } from "../src/recall/deciders/rules.js";
import { SupersessionPass } from "../src/recall/supersession.js";
import type { Decider, Span, SpanJudgment } from "../src/recall/types.js";
import type { TenantContext } from "../src/store/context.js";
import { MemoryRecallStore, span } from "./helpers/recall-memory-store.js";

const CONTEXT: TenantContext = { tenantId: "0191cafe-0000-7000-8000-0000000000a1", userId: "0191cafe-0000-7000-8000-0000000000a1", scopes: ["*"], authType: "dev" };
const WORKSPACE = { path: "/workspace/synthetic", branch: "main" };
const session = (id: string, redactionStatus = "clear") => ({ id, redactionStatus, workspace: WORKSPACE });

/** The rules decider, counting the spans it is asked to judge. */
class CountingDecider extends RulesDecider implements Decider {
  judgedSpans = 0;
  override judge(spans: readonly Span[]): Promise<SpanJudgment[]> {
    this.judgedSpans += spans.length;
    return super.judge(spans);
  }
}

describe("candidate pass", () => {
  it("judges each span once, however often the session is saved", async () => {
    const store = new MemoryRecallStore();
    store.spans.set("s1", [
      span(1, "We decided to keep raw artifacts in edit server/src/ingest/pipeline.ts.", "2026-11-01T10:00:00.000Z"),
      span(2, "running the build again", "2026-11-01T10:01:00.000Z"),
    ]);
    const decider = new CountingDecider();
    const pass = new CandidatePass(store, decider);
    const first = await pass.run(CONTEXT, session("s1"));
    expect(first).toMatchObject({ judged: 2, candidates: 1, remaining: 0 });
    const second = await pass.run(CONTEXT, session("s1"));
    expect(second).toMatchObject({ judged: 0, candidates: 0 });
    expect(decider.judgedSpans).toBe(2);
    const kept = store.rows.find((row) => row.role === "decision")!;
    expect(kept).toMatchObject({ workspace: WORKSPACE.path, branch: "main", files: ["server/src/ingest/pipeline.ts"], stale: false });
    expect(store.rows.find((row) => row.role === "none")!.files).toEqual([]);
  });

  it("judges only the new tail of a growing transcript and drops rows of passages that changed", async () => {
    const store = new MemoryRecallStore();
    const decider = new CountingDecider();
    const pass = new CandidatePass(store, decider);
    store.spans.set("s1", [span(1, "We decided to use the queue.", "2026-11-01T10:00:00.000Z"), span(2, "partial tail", "2026-11-01T10:01:00.000Z")]);
    await pass.run(CONTEXT, session("s1"));
    store.spans.set("s1", [
      span(1, "We decided to use the queue.", "2026-11-01T10:00:00.000Z"),
      span(2, "partial tail, now complete: it must never block uploads", "2026-11-01T10:02:00.000Z"),
    ]);
    const result = await pass.run(CONTEXT, session("s1"));
    expect(result).toMatchObject({ judged: 1, pruned: 1 });
    expect(decider.judgedSpans).toBe(3);
    expect(store.rows.map((row) => row.role).sort()).toEqual(["constraint", "decision"]);
  });

  it("gives a session with secret findings no candidates, and removes those it had", async () => {
    const store = new MemoryRecallStore();
    store.spans.set("s1", [span(1, "We decided to rotate keys monthly.", "2026-11-01T10:00:00.000Z")]);
    const pass = new CandidatePass(store, new CountingDecider());
    await pass.run(CONTEXT, session("s1"));
    expect(store.rows).toHaveLength(1);
    const result = await pass.run(CONTEXT, session("s1", "findings"));
    expect(result.pruned).toBe(1);
    expect(store.rows).toHaveLength(0);
  });

  it("leaves the rest of a large session for the next run", async () => {
    const store = new MemoryRecallStore();
    store.spans.set("s1", Array.from({ length: 5 }, (_, index) => span(index + 1, `step ${index} we decided`, `2026-11-01T10:0${index}:00.000Z`)));
    const pass = new CandidatePass(store, new CountingDecider(), { batch: 2, mostSpans: 3 });
    expect(await pass.run(CONTEXT, session("s1"))).toMatchObject({ judged: 3, remaining: 2 });
    expect(await pass.run(CONTEXT, session("s1"))).toMatchObject({ judged: 2, remaining: 0 });
  });

  it("re-judges under a new model revision and drops the old rows only once it is done", async () => {
    const store = new MemoryRecallStore();
    store.spans.set("s1", [span(1, "We decided A.", "2026-11-01T10:00:00.000Z"), span(2, "We decided B.", "2026-11-01T10:01:00.000Z")]);
    await new CandidatePass(store, new CountingDecider("rules-1")).run(CONTEXT, session("s1"));
    const next = new CandidatePass(store, new CountingDecider("rules-2"), { batch: 1, mostSpans: 1 });
    await next.run(CONTEXT, session("s1"));
    expect(new Set(store.rows.map((row) => row.modelRevision))).toEqual(new Set(["rules-1", "rules-2"]));
    await next.run(CONTEXT, session("s1"));
    expect(store.rows.map((row) => row.modelRevision)).toEqual(["rules-2", "rules-2"]);
  });
});

describe("supersession", () => {
  it("marks an older candidate of the same role stale when a newer one replaces it", async () => {
    const store = new MemoryRecallStore();
    const decider = new CountingDecider();
    const pass = new CandidatePass(store, decider);
    store.spans.set("old", [span(1, "We decided the worker uses the nightly queue for backfills.", "2026-10-01T10:00:00.000Z")]);
    store.spans.set("unrelated", [span(1, "We decided the landing page uses a serif font.", "2026-10-02T10:00:00.000Z")]);
    await pass.run(CONTEXT, session("old"));
    await pass.run(CONTEXT, session("unrelated"));
    store.spans.set("new", [span(1, "We decided the worker no longer uses the nightly queue for backfills.", "2026-11-01T10:00:00.000Z")]);
    const result = await pass.run(CONTEXT, session("new"));
    expect(result.superseded).toBe(1);
    const replaced = store.rows.find((row) => row.sessionId === "old")!;
    const replacer = store.rows.find((row) => row.sessionId === "new")!;
    expect(replaced).toMatchObject({ stale: true, staleBy: replacer.id });
    expect(store.rows.find((row) => row.sessionId === "unrelated")!.stale).toBe(false);
    expect(replacer.stale).toBe(false);
  });

  it("looks only within its window, in both directions", async () => {
    const store = new MemoryRecallStore();
    const decider = new CountingDecider();
    const supersession = new SupersessionPass(store, decider, { windowDays: 30, windowSize: 10, minOverlap: 0.2 });
    const pass = new CandidatePass(store, decider, undefined, supersession);
    store.spans.set("ancient", [span(1, "We decided the worker uses the nightly queue.", "2025-01-01T10:00:00.000Z")]);
    await pass.run(CONTEXT, session("ancient"));
    store.spans.set("new", [span(1, "We decided the worker no longer uses the nightly queue.", "2026-11-01T10:00:00.000Z")]);
    expect((await pass.run(CONTEXT, session("new"))).superseded).toBe(0);
    expect(store.rows.find((row) => row.sessionId === "ancient")!.stale).toBe(false);
    // Written before "new" but judged after it, as a reprocess of an old
    // session would: the fresh candidate is the one replaced.
    store.spans.set("late", [span(1, "We decided the worker uses the nightly queue.", "2026-10-15T10:00:00.000Z")]);
    expect((await pass.run(CONTEXT, session("late"))).superseded).toBe(1);
    expect(store.rows.find((row) => row.sessionId === "late")).toMatchObject({ stale: true, staleBy: store.rows.find((row) => row.sessionId === "new")!.id });
    expect(await supersession.run(CONTEXT, [], pass.key)).toBe(0);
  });
});
