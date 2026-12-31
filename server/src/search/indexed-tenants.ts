import type { EntityManager } from "typeorm";

/** How long a tenant found fully indexed is believed to stay so. */
const REMEMBERED_MS = 5 * 60_000;

const indexedUntil = new Map<string, number>();

/**
 * Whether some session of the tenant is not yet covered by the passage index,
 * so the session-level search still has work.
 *
 * The question costs a probe per session once every session is indexed, which
 * is every search after the backfill. A tenant found fully indexed stays so:
 * every save writes passages, and the pipeline embeds them right after. So the
 * answer "none" is remembered for a few minutes, and the question is asked
 * again after that in case an older server saved something without them.
 */
export async function hasUnindexedSessions(manager: EntityManager, tenantId: string, kind: string, sql: string, now = Date.now()): Promise<boolean> {
  const key = `${kind}:${tenantId}`;
  if ((indexedUntil.get(key) ?? 0) > now) return false;
  const [{ unindexed }] = await manager.query<[{ unindexed: boolean }]>(sql, [tenantId]);
  if (unindexed) indexedUntil.delete(key);
  else indexedUntil.set(key, now + REMEMBERED_MS);
  return unindexed;
}
