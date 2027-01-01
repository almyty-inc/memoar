import type { DataSource } from "typeorm";
import { refreshTermStatistics, termStatisticsStale } from "./term-stats.js";

/** One advisory lock for the whole archive, so only one worker rebuilds statistics at a time. */
const STATISTICS_LOCK = "memoar:term-statistics";

export interface RefreshOptions {
  log?: (line: string) => void;
  /** Checked between tenants. True stops the run, which a later run resumes. */
  stopped?: () => boolean;
}

/**
 * Rebuilds the term statistics of every archive whose snapshot is missing or
 * has drifted, one archive per transaction, under the archive's own tenant
 * setting so row-level security applies as it does to search. Returns how
 * many archives were rebuilt, or null when another worker holds the lock.
 */
export async function refreshStaleTermStatistics(dataSource: DataSource, tenantIds: readonly string[], options: RefreshOptions = {}): Promise<number | null> {
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  try {
    const [{ locked }] = await runner.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked", [STATISTICS_LOCK]) as [{ locked: boolean }];
    if (!locked) return null;
    let refreshed = 0;
    try {
      for (const tenantId of tenantIds) {
        if (options.stopped?.()) break;
        const started = Date.now();
        const result = await dataSource.transaction(async (manager) => {
          await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [tenantId]);
          return await termStatisticsStale(manager, tenantId) ? refreshTermStatistics(manager, tenantId) : null;
        });
        if (!result) continue;
        refreshed += 1;
        options.log?.(`[passages] term statistics for ${tenantId}: ${result.terms} terms over ${result.passages} passages in ${Date.now() - started} ms`);
      }
    } finally {
      await runner.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [STATISTICS_LOCK]);
    }
    return refreshed;
  } finally {
    await runner.release();
  }
}
