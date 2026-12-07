import type { EntityManager } from "typeorm";
import type { TenantContext } from "../context.js";
import { COMPACTED_PATTERN, FILE_KEYS, statsFromDigests, WRITING_TOOL_PATTERN, type SessionStats } from "../session-stats.js";
import { COMPACTION_BLOCK_NAMES } from "../session-header.js";

interface DigestRow {
  at: Date;
  role: string;
  model: string | null;
  tokens: { input?: unknown; output?: unknown; cacheRead?: unknown } | null;
  compacted: boolean;
  hasText: boolean;
  toolCalls: number;
  files: string[] | null;
}

/** A non-empty string at `data->'field'`, or null. Numbers and objects do not count. */
function stringField(field: string): string {
  return `CASE WHEN jsonb_typeof(data->'${field}') = 'string' THEN nullif(data->>'${field}', '') END`;
}

/*
  One row per turn, with the blocks reduced in SQL.

  A 30,000-turn session cannot be hydrated to count it: the text alone is
  hundreds of megabytes. So the blocks never leave the database. Each one is
  reduced to its kind, a file path when it writes one, and two booleans (does
  it say the context was compacted, does it hold any text), and those are
  folded per turn. What comes back is a few small columns per turn.
*/
const DIGEST_SQL = `
  WITH blocks AS (
    SELECT "turnId",
           kind,
           ((kind IN ('text', 'system') AND coalesce(text, '') ~* $3)
             OR (kind = 'system' AND coalesce(name, '') = ANY($5::text[]))) AS compacted,
           (kind = 'text' AND coalesce(text, '') ~ '[^[:space:]]') AS "hasText",
           CASE
             WHEN kind = 'tool_call' AND coalesce(name, '') ~* $4
               THEN coalesce(${FILE_KEYS.map(stringField).join(", ")})
             WHEN kind = 'diff' THEN ${stringField("path")}
           END AS file
      FROM content_blocks
     WHERE "tenantId" = $1 AND "sessionId" = $2
  ), per_turn AS (
    SELECT "turnId",
           bool_or(compacted) AS compacted,
           bool_or("hasText") AS "hasText",
           count(*) FILTER (WHERE kind = 'tool_call')::int AS "toolCalls",
           array_agg(DISTINCT file) FILTER (WHERE file IS NOT NULL) AS files
      FROM blocks
     GROUP BY "turnId"
  )
  SELECT t."capturedAt" AS at, t.role, t.model, t.tokens,
         coalesce(p.compacted, false) AS compacted,
         coalesce(p."hasText", false) AS "hasText",
         coalesce(p."toolCalls", 0) AS "toolCalls",
         p.files
    FROM turns t
    LEFT JOIN per_turn p ON p."turnId" = t.id
   WHERE t."tenantId" = $1 AND t."sessionId" = $2
   ORDER BY t.ordinal`;

/** The figures for one session, or null when the tenant has no such session. */
export async function sessionStats(manager: EntityManager, context: TenantContext, sessionId: string): Promise<SessionStats | null> {
  const found: unknown[] = await manager.query(
    `SELECT 1 FROM sessions WHERE "tenantId" = $1 AND id = $2`,
    [context.tenantId, sessionId],
  );
  if (found.length === 0) return null;
  const rows: DigestRow[] = await manager.query(DIGEST_SQL, [
    context.tenantId, sessionId, COMPACTED_PATTERN, WRITING_TOOL_PATTERN, COMPACTION_BLOCK_NAMES,
  ]);
  return statsFromDigests(rows.map((row) => ({
    at: new Date(row.at).valueOf(),
    role: row.role,
    model: row.model,
    tokens: row.tokens,
    compacted: row.compacted,
    hasText: row.hasText,
    toolCalls: row.toolCalls,
    files: row.files ?? [],
  })));
}
