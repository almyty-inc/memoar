import { uuidV7 } from "../../ids.js";
import type { CandidateQuery, CandidateScope, CandidateWithText, JudgmentKey, NewCandidate, PassageSpan, RecallCandidateStore } from "../../recall/store.js";
import type { CandidateRecord, Outcome, SpanRole } from "../../recall/types.js";
import type { TenantContext } from "../context.js";
import type { TenantRunner } from "./runner.js";

/** Rows per insert statement. The rows travel as 19 arrays, so the bind count is fixed. */
const INSERT_BATCH = 500;

interface CandidateRow {
  id: string; sessionId: string; passageOrdinal: number; turnStart: number; turnEnd: number; spanHash: string;
  role: SpanRole; outcome: Outcome; changingFacts: boolean; score: number; mechanism: string; modelRevision: string;
  promptHash: string; workspace: string; repoKey: string | null; branch: string | null; files: string[]; writtenAt: Date; stale: boolean;
  staleBy: string | null; createdAt: Date; text?: string;
}

const COLUMNS = `c.id, c."sessionId", c."passageOrdinal", c."turnStart", c."turnEnd", c."spanHash", c.role, c.outcome,
  c."changingFacts", c.score, c.mechanism, c."modelRevision", c."promptHash", c.workspace, c."repoKey", c.branch, c.files,
  c."writtenAt", c.stale, c."staleBy", c."createdAt"`;

/** The condition a scope tier puts on `c`, and its one parameter, always `$2`. */
function scopeFilter(scope: CandidateScope): [string, string] | null {
  if (scope.tier === "workspace") return [`c.workspace = $2`, scope.workspace];
  if (scope.tier === "related") return scope.repoKey === null ? null : [`c."repoKey" = $2`, scope.repoKey];
  return [`$2::text IS NOT NULL`, "archive"];
}

function toRecord(row: CandidateRow): CandidateRecord {
  return {
    id: row.id, sessionId: row.sessionId, passageOrdinal: row.passageOrdinal, turnStart: row.turnStart,
    turnEnd: row.turnEnd, spanHash: row.spanHash, role: row.role, outcome: row.outcome,
    changingFacts: row.changingFacts, score: Number(row.score), mechanism: row.mechanism,
    modelRevision: row.modelRevision, promptHash: row.promptHash, workspace: row.workspace, repoKey: row.repoKey, branch: row.branch,
    files: row.files, writtenAt: new Date(row.writtenAt).toISOString(), stale: row.stale, staleBy: row.staleBy, createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** Candidate rows under the tenant's row-level policy, in raw SQL like the passages they cite. */
export class PostgresRecallCandidateStore implements RecallCandidateStore {
  constructor(private readonly runner: TenantRunner) {}

  sessionSpans(context: TenantContext, sessionId: string): Promise<PassageSpan[]> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: { ordinal: number; turnStart: number; turnEnd: number; text: string; hash: string; writtenAt: Date }[] = await manager.query(`
        SELECT p.ordinal, p."turnStart", p."turnEnd", p.text, p."contentHash" AS hash,
               coalesce(t."capturedAt", s."capturedUpdatedAt") AS "writtenAt"
          FROM session_passages p
          JOIN sessions s ON s.id = p."sessionId" AND s."tenantId" = p."tenantId"
          LEFT JOIN turns t ON t."tenantId" = p."tenantId" AND t."sessionId" = p."sessionId" AND t.ordinal = p."turnEnd"
         WHERE p."tenantId" = $1 AND p."sessionId" = $2 AND p.ordinal > 0
         ORDER BY p.ordinal
      `, [context.tenantId, sessionId]);
      return rows.map((row) => ({ ...row, writtenAt: new Date(row.writtenAt).toISOString() }));
    });
  }

  judgedHashes(context: TenantContext, sessionId: string, key: JudgmentKey): Promise<Set<string>> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: { spanHash: string }[] = await manager.query(`
        SELECT "spanHash" FROM recall_candidates
         WHERE "tenantId" = $1 AND "sessionId" = $2 AND "modelRevision" = $3 AND "promptHash" = $4
      `, [context.tenantId, sessionId, key.modelRevision, key.promptHash]);
      return new Set(rows.map((row) => row.spanHash));
    });
  }

  saveJudgments(context: TenantContext, rows: readonly NewCandidate[]): Promise<CandidateRecord[]> {
    if (rows.length === 0) return Promise.resolve([]);
    return this.runner.inTenant(context, async (manager) => {
      const written: CandidateRecord[] = [];
      for (let start = 0; start < rows.length; start += INSERT_BATCH) {
        const batch = rows.slice(start, start + INSERT_BATCH);
        const column = <K extends keyof NewCandidate>(key: K) => batch.map((row) => row[key]);
        const inserted: CandidateRow[] = await manager.query(`
          INSERT INTO recall_candidates AS c (id, "tenantId", "sessionId", "passageOrdinal", "turnStart", "turnEnd", "spanHash",
            role, outcome, "changingFacts", score, mechanism, "modelRevision", "promptHash", workspace, "repoKey", branch, files, "writtenAt")
          SELECT x.id, $1, x.sid, x.ordinal, x.start, x.finish, x.hash, x.role, x.outcome, x.changing, x.score,
                 x.mechanism, x.revision, x.prompt, x.workspace, x.repo, x.branch,
                 CASE WHEN x.files = '' THEN '{}'::text[] ELSE string_to_array(x.files, E'\\n') END, x.written
            FROM unnest($2::uuid[], $3::uuid[], $4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[],
                        $10::boolean[], $11::real[], $12::text[], $13::text[], $14::text[], $15::text[], $16::text[],
                        $17::text[], $18::timestamptz[], $19::text[])
              AS x(id, sid, ordinal, start, finish, hash, role, outcome, changing, score, mechanism, revision,
                   prompt, workspace, branch, files, written, repo)
          ON CONFLICT ON CONSTRAINT recall_candidates_judgment DO NOTHING
          RETURNING ${COLUMNS}
        `, [
          context.tenantId, batch.map(() => uuidV7()), column("sessionId"), column("passageOrdinal"), column("turnStart"),
          column("turnEnd"), column("spanHash"), column("role"), column("outcome"), column("changingFacts"), column("score"),
          column("mechanism"), column("modelRevision"), column("promptHash"), column("workspace"), column("branch"),
          batch.map((row) => row.files.join("\n")), column("writtenAt"), column("repoKey"),
        ]);
        written.push(...inserted.map(toRecord));
      }
      return written;
    });
  }

  pruneSession(context: TenantContext, sessionId: string, liveHashes: readonly string[], keep?: JudgmentKey): Promise<number> {
    return this.runner.inTenant(context, async (manager) => {
      const result: [unknown[], number] = await manager.query(`
        DELETE FROM recall_candidates
         WHERE "tenantId" = $1 AND "sessionId" = $2
           AND (NOT ("spanHash" = ANY($3::text[]))
                OR ($4::text IS NOT NULL AND ("modelRevision" <> $4 OR "promptHash" <> $5)))
      `, [context.tenantId, sessionId, [...liveHashes], keep?.modelRevision ?? null, keep?.promptHash ?? null]);
      return result[1];
    });
  }

  candidates(context: TenantContext, query: CandidateQuery): Promise<CandidateWithText[]> {
    const scoped = scopeFilter(query.scope);
    if (!scoped) return Promise.resolve([]);
    const [filter, value] = scoped;
    return this.runner.inTenant(context, async (manager) => {
      const rows: CandidateRow[] = await manager.query(`
        SELECT ${COLUMNS}, p.text
          FROM recall_candidates c
          CROSS JOIN LATERAL (
            SELECT text FROM session_passages p
             WHERE p."tenantId" = c."tenantId" AND p."sessionId" = c."sessionId" AND p."contentHash" = c."spanHash"
             LIMIT 1
          ) p
         WHERE c."tenantId" = $1 AND ${filter} AND c.mechanism = $3 AND c."modelRevision" = $4
           AND c."promptHash" = $5 AND c.role <> 'none' AND c."writtenAt" <= $6 AND c."writtenAt" >= $7
           AND ($8 OR NOT c.stale)
           AND ($10::timestamptz IS NULL OR (c."writtenAt", c.id) < ($10::timestamptz, $11::uuid))
         ORDER BY c."writtenAt" DESC, c.id DESC
         LIMIT $9
      `, [
        context.tenantId, value, query.mechanism, query.modelRevision, query.promptHash,
        query.before, query.after, query.includeStale, query.limit, query.cursor?.writtenAt ?? null, query.cursor?.id ?? null,
      ]);
      return rows.map((row) => ({ ...toRecord(row), text: row.text ?? "" }));
    });
  }

  latestKey(context: TenantContext): Promise<JudgmentKey | null> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: JudgmentKey[] = await manager.query(`
        SELECT mechanism, "modelRevision", "promptHash" FROM recall_candidates
         WHERE "tenantId" = $1 ORDER BY "createdAt" DESC LIMIT 1
      `, [context.tenantId]);
      return rows[0] ?? null;
    });
  }

  repoKeyFor(context: TenantContext, workspace: string): Promise<string | null> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: { repoKey: string }[] = await manager.query(`
        SELECT "repoKey" FROM recall_candidates WHERE "tenantId" = $1 AND workspace = $2 AND "repoKey" IS NOT NULL LIMIT 1
      `, [context.tenantId, workspace]);
      return rows[0]?.repoKey ?? null;
    });
  }

  async markStale(context: TenantContext, marks: readonly { id: string; staleBy: string }[]): Promise<void> {
    if (marks.length === 0) return;
    await this.runner.inTenant(context, (manager) => manager.query(`
      UPDATE recall_candidates c SET stale = true, "staleBy" = x.replacer
        FROM unnest($2::uuid[], $3::uuid[]) AS x(id, replacer)
       WHERE c."tenantId" = $1 AND c.id = x.id
    `, [context.tenantId, marks.map((mark) => mark.id), marks.map((mark) => mark.staleBy)]));
  }
}
