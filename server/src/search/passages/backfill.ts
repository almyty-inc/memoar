import type { DataSource } from "typeorm";
import type { PassageEmbedder, PassageIndexStore, TenantContext } from "../../archive-store.js";

/** The system identity the backfill acts as inside each tenant. */
const BACKFILL_USER = "00000000-0000-7000-8000-00000000babe";
/** One advisory lock for the whole archive, so only one worker backfills at a time. */
const BACKFILL_LOCK = "memoar:passage-backfill";

export interface BackfillStore extends PassageIndexStore {
  listTenantIds(): Promise<string[]>;
}

export interface BackfillOptions {
  /** Sessions read from the backlog per round. */
  batch?: number;
  /** Pause between rounds, so the backfill yields to ingest and search. */
  pauseMs?: number;
  /** Only these tenants, for an operator run. */
  tenantIds?: readonly string[];
  log?: (line: string) => void;
  /** Checked between sessions. True stops the run, which a later run resumes. */
  stopped?: () => boolean;
}

export interface BackfillResult { sessions: number; passagesEmbedded: number; failed: number }

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Builds and embeds passages for every session that lacks them.
 *
 * Idempotent and resumable: it asks each tenant for its backlog (sessions with
 * no passages from the current builder, or without vectors from the current
 * provider), newest first, and works through it one session per transaction.
 * A session it cannot do is skipped for the rest of the run and comes up again
 * in the next one. Stopping it at any point loses nothing.
 */
export async function backfillPassages(store: BackfillStore, embedder: PassageEmbedder | null, options: BackfillOptions = {}): Promise<BackfillResult> {
  const batch = options.batch ?? 25;
  const result: BackfillResult = { sessions: 0, passagesEmbedded: 0, failed: 0 };
  const tenants = options.tenantIds ?? await store.listTenantIds();
  for (const tenantId of tenants) {
    const context: TenantContext = { tenantId, userId: BACKFILL_USER, scopes: ["*"], authType: "machine" };
    const attempted = new Set<string>();
    for (;;) {
      if (options.stopped?.()) return result;
      const backlog = (await store.passageBacklog(context, batch + attempted.size, embedder)).filter((id) => !attempted.has(id));
      if (backlog.length === 0) break;
      for (const sessionId of backlog.slice(0, batch)) {
        if (options.stopped?.()) return result;
        attempted.add(sessionId);
        try {
          await store.reindexPassages(context, sessionId);
          if (embedder) result.passagesEmbedded += await store.embedPassages(context, sessionId, embedder);
          result.sessions += 1;
        } catch (error) {
          result.failed += 1;
          options.log?.(`[passages] ${tenantId} ${sessionId} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      options.log?.(`[passages] ${tenantId}: ${result.sessions} sessions indexed, ${result.passagesEmbedded} passages embedded, ${result.failed} failed`);
      if (options.pauseMs) await sleep(options.pauseMs);
    }
  }
  return result;
}

/**
 * Runs the backfill unless another process already is, holding a session-level
 * advisory lock on a connection of its own for the length of the run. Several
 * worker replicas start it together. One does the work, and the others return
 * at once.
 */
export async function backfillPassagesOnce(dataSource: DataSource, store: BackfillStore, embedder: PassageEmbedder | null, options: BackfillOptions = {}): Promise<BackfillResult | null> {
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  try {
    const [{ locked }] = await runner.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked", [BACKFILL_LOCK]) as [{ locked: boolean }];
    if (!locked) return null;
    try {
      return await backfillPassages(store, embedder, options);
    } finally {
      await runner.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [BACKFILL_LOCK]);
    }
  } finally {
    await runner.release();
  }
}
