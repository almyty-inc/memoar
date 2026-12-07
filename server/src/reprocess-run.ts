import type { TenantContext } from "./archive-store.js";

/** What a reprocess run keeps of one artifact: its digest, its outcome and the ids it wrote. */
export interface ReprocessResult {
  sha256: string;
  status: string;
  sessionIds?: string[];
  error?: string;
}

/** The one call the run makes per artifact. `IngestPipeline` is one. */
export interface ReprocessPipeline {
  process(context: TenantContext, sha256: string): Promise<{ status: string; sessionIds: readonly string[] }>;
}

export interface ReprocessLoopOptions {
  /** Called after each artifact, with how many are done. */
  onProgress?: ((done: number, total: number, result: ReprocessResult) => void) | undefined;
  /** Runs a collection between artifacts when node was started with `--expose-gc`. */
  collect?: (() => void) | undefined;
}

/**
 * Parses the artifacts one at a time and keeps only what the report needs.
 *
 * A run over a whole archive parses thousands of artifacts, some of them
 * hundreds of megabytes. The loop takes digests rather than artifact records,
 * awaits each parse before it starts the next, and copies the outcome into a
 * fresh result of strings, so nothing the parse built (the bytes, the parsed
 * sessions, their turns) stays reachable from the run once it returns. Run
 * inside the live worker, an earlier version shared the worker's memory limit
 * and the worker was killed for it on production.
 */
export async function reprocessArtifacts(
  pipeline: ReprocessPipeline,
  context: TenantContext,
  digests: readonly string[],
  options: ReprocessLoopOptions = {},
): Promise<ReprocessResult[]> {
  const results: ReprocessResult[] = [];
  for (const sha256 of digests) {
    let result: ReprocessResult;
    try {
      const outcome = await pipeline.process(context, sha256);
      result = { sha256, status: String(outcome.status), sessionIds: outcome.sessionIds.map(String) };
    } catch (error) {
      result = { sha256, status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    results.push(result);
    options.onProgress?.(results.length, digests.length, result);
    options.collect?.();
  }
  return results;
}

/** `global.gc` when node runs with `--expose-gc`, and nothing otherwise. */
export function exposedCollector(): (() => void) | undefined {
  const gc = (globalThis as { gc?: unknown }).gc;
  return typeof gc === "function" ? () => (gc as () => void)() : undefined;
}
