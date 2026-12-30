import type { EntityManager } from "typeorm";
import { SessionEntity, type SessionRow } from "../../entities.js";
import { workspaceTerms, type SessionFacetCounts, type SessionFilter, type SessionHeader, type TenantContext } from "../context.js";
import type { LineageRow } from "../lineage.js";
import { ACTIVE_GAP_SECONDS, COMPACTION_BLOCK_NAMES } from "../session-header.js";
import { sessionFields } from "./assemble.js";
import { decodeCursor, encodeCursor, likePattern, TenantScope, workspaceMatchSql } from "./runner.js";

export interface SessionRowPage {
  rows: SessionRow[];
  total: number;
  nextCursor: string | null;
}

/**
 * The columns a list row is built from. The search document, its vector and
 * the embedding run to megabytes for a long session and a list never shows
 * them, so a page of thirty such sessions no longer reads and parses them.
 */
const LIST_COLUMNS = [
  "id", "tenantId", "source", "workspace", "capturedCreatedAt", "capturedUpdatedAt", "title", "summary",
  "models", "tokenTotals", "provenance", "visibility", "ext", "redactionStatus", "createdAt", "updatedAt",
].map((column) => `session.${column}`);

/** One page of session rows in list order, with the total the filter matches. */
export async function sessionRowPage(manager: EntityManager, context: TenantContext, filter: SessionFilter): Promise<SessionRowPage> {
  const query = TenantScope.apply(manager.getRepository(SessionEntity).createQueryBuilder("session"), "session", context)
    .select(LIST_COLUMNS)
    .orderBy("session.capturedUpdatedAt", "DESC")
    .addOrderBy("session.id", "DESC");
  if (filter.agent) query.andWhere("session.source ->> 'tool' = :agent", { agent: filter.agent });
  const workspaces = workspaceTerms(filter);
  if (workspaces.length > 0) {
    query.andWhere(workspaceMatchSql("session.workspace ->> 'path'", "ANY(CAST(:workspaces AS text[]))", workspaces), { workspaces: workspaces.map(likePattern) });
  }
  if (filter.machineId) query.andWhere("session.source ->> 'machineId' = :machineId", { machineId: filter.machineId });
  if (filter.model) query.andWhere(":model = ANY(session.models)", { model: filter.model });
  if (filter.from) query.andWhere("session.capturedUpdatedAt >= :from", { from: filter.from });
  if (filter.to) query.andWhere("session.capturedUpdatedAt <= :to", { to: filter.to });
  if (filter.excludeIds?.length) query.andWhere("session.id <> ALL(CAST(:excludeIds AS uuid[]))", { excludeIds: [...filter.excludeIds] });
  // How many match the filter, before the cursor narrows it to one page.
  // Without this the client can say how many sessions it is holding but not
  // how many there are, which is the number a reader actually wants.
  const total = await query.getCount();

  if (filter.cursor) {
    const cursor = decodeCursor(filter.cursor);
    if (cursor) query.andWhere("(session.capturedUpdatedAt, session.id) < (:cursorDate, :cursorId)", {
      cursorDate: cursor.updatedAt,
      cursorId: cursor.id,
    });
  }
  const rows = await query.take(filter.limit + 1).getMany();
  const hasNext = rows.length > filter.limit;
  const pageRows = rows.slice(0, filter.limit);
  const last = pageRows.at(-1);
  return { rows: pageRows, total, nextCursor: hasNext && last ? encodeCursor(last.capturedUpdatedAt, last.id) : null };
}

/** The list columns of the named sessions, in no particular order. */
export function sessionListRows(manager: EntityManager, context: TenantContext, ids: readonly string[]): Promise<SessionRow[]> {
  return TenantScope.apply(manager.getRepository(SessionEntity).createQueryBuilder("session"), "session", context)
    .select(LIST_COLUMNS)
    .andWhere("session.id = ANY(CAST(:ids AS uuid[]))", { ids: [...new Set(ids)] })
    .getMany();
}

/** Every agent and project the tenant has sessions from: two grouped counts. */
export async function sessionFacets(manager: EntityManager, context: TenantContext): Promise<SessionFacetCounts> {
  const [sources, workspaces] = await Promise.all([
    manager.query<{ source: string; sessions: number }[]>(
      `SELECT source->>'tool' AS source, count(*)::int AS sessions
         FROM sessions WHERE "tenantId" = $1
        GROUP BY 1 ORDER BY 2 DESC, 1`,
      [context.tenantId],
    ),
    manager.query<{ path: string; sessions: number; last: Date }[]>(
      `SELECT workspace->>'path' AS path, count(*)::int AS sessions, max("capturedUpdatedAt") AS last
         FROM sessions WHERE "tenantId" = $1
        GROUP BY 1 ORDER BY 3 DESC, 1`,
      [context.tenantId],
    ),
  ]);
  return {
    sources,
    workspaces: workspaces.map((row) => ({ path: row.path, sessions: row.sessions, lastUpdatedAt: new Date(row.last).toISOString() })),
  };
}

interface TurnStats {
  sessionId: string;
  turns: number;
  first: Date | null;
  last: Date | null;
  active: number | null;
  compactions: number;
}

/**
 * Counts a session's turns and compaction turns from its rows. The list reads
 * the numbers the save stored instead and comes here only for a session saved
 * before they were stored, so a long session no longer costs every list page.
 */
async function countedStats(manager: EntityManager, context: TenantContext, ids: readonly string[]): Promise<TurnStats[]> {
  if (ids.length === 0) return [];
  const stats: Omit<TurnStats, "compactions">[] = await manager.query(
    `SELECT "sessionId", count(*)::int AS turns, min(at) AS first, max(at) AS last,
            round(COALESCE(sum(extract(epoch FROM gap)) FILTER (WHERE gap <= make_interval(secs => $3)), 0))::int AS active
       FROM (SELECT "sessionId", "capturedAt" AS at,
                    "capturedAt" - lag("capturedAt") OVER (PARTITION BY "sessionId" ORDER BY "capturedAt") AS gap
               FROM turns WHERE "tenantId" = $1 AND "sessionId" = ANY($2::uuid[])) dated
      GROUP BY "sessionId"`,
    [context.tenantId, ids, ACTIVE_GAP_SECONDS],
  );
  const compactions: { sessionId: string; compactions: number }[] = await manager.query(
    `SELECT "sessionId", count(DISTINCT "turnId")::int AS compactions
       FROM content_blocks
      WHERE "tenantId" = $1 AND "sessionId" = ANY($2::uuid[]) AND kind = 'system' AND name = ANY($3::text[])
      GROUP BY "sessionId"`,
    [context.tenantId, ids, COMPACTION_BLOCK_NAMES],
  );
  const compacted = new Map(compactions.map((row) => [row.sessionId, row.compactions]));
  return stats.map((stat) => ({ ...stat, compactions: compacted.get(stat.sessionId) ?? 0 }));
}

/** The list rows for a page: one read of the stored numbers, one row per session. */
export async function sessionHeaders(manager: EntityManager, context: TenantContext, rows: readonly SessionRow[]): Promise<SessionHeader[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const stored: TurnStats[] = await manager.query(
    `SELECT "sessionId", "turnCount" AS turns, "firstTurnAt" AS first, "lastTurnAt" AS last,
            "activeSeconds" AS active, compactions
       FROM session_list_stats WHERE "tenantId" = $1 AND "sessionId" = ANY($2::uuid[])`,
    [context.tenantId, ids],
  );
  const known = new Set(stored.map((stat) => stat.sessionId));
  const stats = [...stored, ...await countedStats(manager, context, ids.filter((id) => !known.has(id)))];
  const bySession = new Map(stats.map((stat) => [stat.sessionId, stat]));
  return rows.map((row) => {
    const stat = bySession.get(row.id);
    return {
      ...sessionFields(row),
      turnCount: stat?.turns ?? 0,
      firstTurnAt: stat?.first ? new Date(stat.first).toISOString() : null,
      lastTurnAt: stat?.last ? new Date(stat.last).toISOString() : null,
      activeSeconds: stat?.active ?? 0,
      compactions: stat?.compactions ?? 0,
    };
  });
}

/** The columns `SessionLineage` reads, for every session of the account. */
export async function sessionLineageRows(manager: EntityManager, context: TenantContext): Promise<LineageRow[]> {
  const rows: (Omit<LineageRow, "createdAt" | "updatedAt"> & { createdAt: Date; updatedAt: Date })[] = await manager.query(
    `SELECT id, source->>'tool' AS tool, source->>'machineId' AS "machineId", workspace->>'path' AS workspace,
            source->>'nativeSessionId' AS "nativeSessionId", "capturedCreatedAt" AS "createdAt", "capturedUpdatedAt" AS "updatedAt",
            NULLIF(jsonb_strip_nulls(jsonb_build_object('claudeCode', ext->'claudeCode', 'codex', ext->'codex')), '{}'::jsonb) AS ext
       FROM sessions WHERE "tenantId" = $1`,
    [context.tenantId],
  );
  return rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString() }));
}
