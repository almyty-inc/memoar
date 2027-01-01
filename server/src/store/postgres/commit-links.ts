import type { TenantContext } from "../context.js";
import type { CommitLinkInput, CommitLinkQuery, CommitLinks, StoredCommitLink } from "../commit-links.js";
import type { TenantRunner } from "./runner.js";

interface Row {
  sessionId: string;
  commitSha: string;
  repository: string | null;
  committedAt: Date;
  files: StoredCommitLink["files"];
  pullRequests: string[];
  origin: StoredCommitLink["origin"];
  trace: Record<string, unknown> | null;
  firstOrdinal: number | null;
  lastOrdinal: number | null;
}

// The turn range is read, not stored: a session parsed again keeps its link
// and gets the ordinals of its current turns. It runs from the turn under way
// when the window opened to the last turn begun before it closed, as
// `turnRangeOf` does.
const SELECT = `
  SELECT l."sessionId", l."commitSha", l.repository, l."committedAt", l.files, l."pullRequests", l.origin, l.trace,
         coalesce(span.under_way, span.first) AS "firstOrdinal", span.last AS "lastOrdinal"
  FROM commit_links l
  LEFT JOIN LATERAL (
    SELECT min(t.ordinal) AS first, max(t.ordinal) AS last,
           max(t.ordinal) FILTER (WHERE t."capturedAt" <= l."turnsFrom") AS under_way
    FROM turns t
    WHERE t."sessionId" = l."sessionId" AND t."capturedAt" <= l."turnsTo"
  ) span ON true`;

function view(row: Row): StoredCommitLink {
  return {
    sessionId: row.sessionId,
    commitSha: row.commitSha,
    repository: row.repository,
    committedAt: new Date(row.committedAt).toISOString(),
    turnRange: row.firstOrdinal === null || row.lastOrdinal === null
      ? null : { firstOrdinal: row.firstOrdinal, lastOrdinal: row.lastOrdinal },
    files: row.files,
    pullRequests: row.pullRequests,
    origin: row.origin,
    ...(row.trace ? { trace: row.trace } : {}),
  };
}

export class PostgresCommitLinks implements CommitLinks {
  constructor(private readonly runner: TenantRunner) {}

  async resolve(context: TenantContext, tool: string, nativeSessionId: string): Promise<string | null> {
    const rows = await this.runner.inTenant<{ sessionId: string }[]>(context, (manager) => manager.query(
      `SELECT i."sessionId" FROM session_identities i JOIN sessions s ON s.id = i."sessionId"
       WHERE i."tenantId" = $1 AND i."sourceTool" = $2 AND i."nativeSessionId" = $3
         AND ($4::text IS NULL OR s.source->>'machineId' = $4)`,
      [context.tenantId, tool, nativeSessionId, context.machineId ?? null],
    ));
    return rows[0]?.sessionId ?? null;
  }

  async put(context: TenantContext, sessionId: string, link: CommitLinkInput): Promise<void> {
    await this.runner.inTenant(context, (manager) => manager.query(
      `INSERT INTO commit_links ("tenantId", "sessionId", "commitSha", repository, "committedAt", "turnsFrom", "turnsTo",
                                 files, "pullRequests", origin, trace)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::text[],$10,$11::jsonb)
       ON CONFLICT ("tenantId", "sessionId", "commitSha") DO UPDATE SET
         repository = EXCLUDED.repository, "committedAt" = EXCLUDED."committedAt",
         "turnsFrom" = EXCLUDED."turnsFrom", "turnsTo" = EXCLUDED."turnsTo", files = EXCLUDED.files,
         "pullRequests" = EXCLUDED."pullRequests", origin = EXCLUDED.origin, trace = EXCLUDED.trace, "updatedAt" = now()`,
      [
        context.tenantId, sessionId, link.commitSha, link.repository, link.committedAt, link.turnsFrom, link.turnsTo,
        JSON.stringify(link.files), link.pullRequests, link.origin, link.trace ? JSON.stringify(link.trace) : null,
      ],
    ));
  }

  async forSession(context: TenantContext, sessionId: string): Promise<StoredCommitLink[]> {
    const rows = await this.runner.inTenant<Row[]>(context, (manager) => manager.query(
      `${SELECT} WHERE l."tenantId" = $1 AND l."sessionId" = $2 ORDER BY l."committedAt", l."commitSha"`,
      [context.tenantId, sessionId],
    ));
    return rows.map(view);
  }

  async find(context: TenantContext, query: CommitLinkQuery): Promise<StoredCommitLink[]> {
    const rows = await this.runner.inTenant<Row[]>(context, (manager) => manager.query(
      `${SELECT} WHERE l."tenantId" = $1
         AND ($2::text IS NULL OR l."commitSha" LIKE $2 || '%')
         AND ($3::text IS NULL OR l."pullRequests" @> ARRAY[$3::text])
         AND ($4::text IS NULL OR l.repository = $4)
       ORDER BY l."committedAt" DESC, l."commitSha", l."sessionId" LIMIT $5`,
      [context.tenantId, query.commit?.toLowerCase() ?? null, query.pr ?? null, query.repository ?? null, query.limit],
    ));
    return rows.map(view);
  }
}
