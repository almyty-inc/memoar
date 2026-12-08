import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import { reprocessArtifacts, type ReprocessPipeline } from "../src/reprocess-run.js";

const context: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000b1",
  userId: "0191cafe-0000-7000-8000-0000000000b2",
  scopes: ["ingest:write"],
  authType: "machine",
  machineId: "0191cafe-0000-7000-8000-0000000000b3",
};

const digests = ["a".repeat(64), "b".repeat(64), "c".repeat(64)];

/** A parse that returns its session along with the outcome, as a careless pipeline might. */
function heavyPipeline(parsed: WeakRef<object>[]): ReprocessPipeline & { inFlight: number; peak: number } {
  const pipeline = {
    inFlight: 0,
    peak: 0,
    async process(_context: TenantContext, sha256: string) {
      pipeline.inFlight += 1;
      pipeline.peak = Math.max(pipeline.peak, pipeline.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      const session = { id: `session-${sha256.slice(0, 4)}`, turns: Array.from({ length: 2000 }, (_, index) => ({ index, text: "x".repeat(64) })) };
      parsed.push(new WeakRef(session));
      pipeline.inFlight -= 1;
      return { status: "parsed", sessionIds: [session.id], session };
    },
  };
  return pipeline;
}

describe("the reprocess loop", () => {
  it("keeps only digests, statuses and session ids", async () => {
    const parsed: WeakRef<object>[] = [];
    const results = await reprocessArtifacts(heavyPipeline(parsed), context, digests);

    expect(results).toEqual(digests.map((sha256) => ({ sha256, status: "parsed", sessionIds: [`session-${sha256.slice(0, 4)}`] })));
    for (const result of results) expect(Object.keys(result).sort()).toEqual(["sessionIds", "sha256", "status"]);
  });

  it("parses one artifact at a time and collects between them", async () => {
    const pipeline = heavyPipeline([]);
    let collections = 0;
    const seen: number[] = [];
    await reprocessArtifacts(pipeline, context, digests, {
      collect: () => { collections += 1; },
      onProgress: (done, total) => seen.push(done * 10 + total),
    });

    expect(pipeline.peak).toBe(1);
    expect(collections).toBe(digests.length);
    expect(seen).toEqual([13, 23, 33]);
  });

  it("lets every parsed session be collected once its artifact is done", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const parsed: WeakRef<object>[] = [];
    const results = await reprocessArtifacts(heavyPipeline(parsed), context, digests, { collect: gc });
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();

    expect(parsed).toHaveLength(digests.length);
    expect(parsed.filter((ref) => ref.deref() !== undefined)).toEqual([]);
    expect(results).toHaveLength(digests.length);
  });

  it("records a failure and goes on to the next artifact", async () => {
    const calls: string[] = [];
    const pipeline: ReprocessPipeline = {
      process(_context, sha256) {
        calls.push(sha256);
        if (sha256 === digests[1]) return Promise.reject(new Error("deadlock detected"));
        return Promise.resolve({ status: "parsed", sessionIds: [] });
      },
    };
    const results = await reprocessArtifacts(pipeline, context, digests);

    expect(calls).toEqual(digests);
    expect(results[1]).toEqual({ sha256: digests[1], status: "failed", error: "deadlock detected" });
    expect(results[2]).toEqual({ sha256: digests[2], status: "parsed", sessionIds: [] });
  });
});
