import type { DataSource } from "typeorm";
import { hasPassageIndex, type PassageEmbedder } from "../../archive-store.js";
import { backfillPassagesOnce, type BackfillStore } from "./backfill.js";
import { refreshStaleTermStatistics } from "./term-stats-refresh.js";

/**
 * Starts the passage backfill in the worker: once at start, then again on an
 * interval, so sessions saved before the passage index existed are indexed
 * without anybody running a command, and a session that failed is tried again
 * later. A run with nothing to do costs one backlog query per tenant.
 *
 * `MEMOAR_PASSAGE_BACKFILL=false` turns it off, for an operator who runs
 * `backfill-passages` by hand instead.
 */
export function startPassageBackfill(
  dataSource: DataSource | null,
  store: object,
  embedder: PassageEmbedder | null,
  env: Record<string, string | undefined> = process.env,
): { stop(): void } {
  if (!dataSource || env.MEMOAR_PASSAGE_BACKFILL === "false" || !hasPassageIndex(store) || typeof (store as Partial<BackfillStore>).listTenantIds !== "function") {
    return { stop: () => undefined };
  }
  const indexed = store as BackfillStore;
  let stopped = false;
  let running = false;
  const run = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      const options = {
        pauseMs: Number(env.MEMOAR_PASSAGE_BACKFILL_PAUSE_MS ?? 200),
        stopped: () => stopped,
        log: (line: string) => console.log(line),
      };
      // Passages first, for every session, then vectors. Building passages is
      // cheap and makes keyword search reach the whole archive within the
      // first run, while embedding them can take far longer on a small CPU.
      if (embedder) await backfillPassagesOnce(dataSource, indexed, null, options);
      const result = stopped ? null : await backfillPassagesOnce(dataSource, indexed, embedder, options);
      if (result && (result.sessions > 0 || result.failed > 0)) {
        console.log(`[passages] backfill done: ${result.sessions} sessions, ${result.passagesEmbedded} passages embedded, ${result.failed} failed`);
      }
      // The ranking statistics follow the passages: rebuilt for an archive
      // whose passages have grown or shrunk by a tenth since they were counted.
      if (!stopped) await refreshStaleTermStatistics(dataSource, await indexed.listTenantIds(), options);
    } catch (error) {
      console.error("[passages] backfill failed", error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => { void run(); }, Number(env.MEMOAR_PASSAGE_BACKFILL_INTERVAL_MS ?? 3_600_000));
  return { stop: () => { stopped = true; clearInterval(timer); } };
}
