import { createHash } from "node:crypto";
import type { EntityManager } from "typeorm";
import { BLOCK_CHARACTERS, buildPassages, contextHeader, PASSAGE_BUILDER_VERSION, type PassageSource, type PassageSourceTurn } from "../../search/passages/build.js";
import { indexText } from "../../search/passages/terms.js";
import type { TenantContext } from "../context.js";
import type { TenantRunner } from "./runner.js";

/** Characters of passage text per insert statement. */
const CHARACTERS_PER_INSERT = 4 * 1024 * 1024;

interface PassageRow { ordinal: number; turnStart: number; turnEnd: number; text: string; indexed: string; hash: string }

function rowsOf(session: PassageSource): PassageRow[] {
  const header = contextHeader(session);
  return buildPassages(session).map((passage) => ({
    ...passage,
    indexed: indexText(`${header}\n${passage.text}`),
    hash: createHash("sha1").update(`${PASSAGE_BUILDER_VERSION}\n${header}\n${passage.text}`).digest("hex"),
  }));
}

function* batches(rows: readonly PassageRow[]): Generator<PassageRow[]> {
  let batch: PassageRow[] = [];
  let held = 0;
  for (const row of rows) {
    const size = row.text.length + row.indexed.length;
    if (batch.length > 0 && held + size > CHARACTERS_PER_INSERT) {
      yield batch;
      batch = [];
      held = 0;
    }
    batch.push(row);
    held += size;
  }
  if (batch.length > 0) yield batch;
}

/**
 * Writes a session's passages, keeping the ones that have not changed.
 *
 * The agent uploads a growing transcript again every time it grows, so a save
 * mostly repeats the passages of the last one and adds a few at the end. A
 * passage whose text and session line are unchanged keeps its row, and with it
 * its vector, so only new passages are embedded again.
 *
 * Two statements whatever the session holds: one deletes the rows whose
 * ordinal and hash are not in the new set, and one inserts the passages whose
 * ordinal is then free, computing a tsvector only for those. The insert also
 * adds their words to the archive's vocabulary for the misspelling fallback:
 * words only, since digits are mostly hashes and ids, in sorted order so two
 * saves adding the same new word wait for each other and never deadlock.
 */
export async function storePassages(manager: EntityManager, tenantId: string, sessionId: string, session: PassageSource): Promise<void> {
  const rows = rowsOf(session);
  await manager.query(`
    DELETE FROM session_passages p
     WHERE p."tenantId" = $1 AND p."sessionId" = $2
       AND (p.ordinal, p."contentHash") NOT IN (SELECT * FROM unnest($3::int[], $4::text[]))
  `, [tenantId, sessionId, rows.map((row) => row.ordinal), rows.map((row) => row.hash)]);
  for (const batch of batches(rows)) {
    await manager.query(`
      WITH inserted AS (
        INSERT INTO session_passages ("sessionId", "tenantId", ordinal, "turnStart", "turnEnd", text, tsv, "contentHash", "builderVersion")
        SELECT $1, $2, x.ordinal, x.start, x.finish, x.text, to_tsvector('simple', x.indexed), x.hash, $3
          FROM unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[]) AS x(ordinal, start, finish, text, indexed, hash)
         WHERE NOT EXISTS (SELECT 1 FROM session_passages e WHERE e."sessionId" = $1 AND e.ordinal = x.ordinal)
        RETURNING tsv
      )
      INSERT INTO passage_terms ("tenantId", term)
      SELECT DISTINCT $2::uuid, word FROM inserted CROSS JOIN LATERAL unnest(tsvector_to_array(inserted.tsv)) AS word
       WHERE length(word) BETWEEN 4 AND 32 AND word !~ '[0-9]'
       ORDER BY 2
      ON CONFLICT DO NOTHING
    `, [
      sessionId, tenantId, PASSAGE_BUILDER_VERSION,
      batch.map((row) => row.ordinal), batch.map((row) => row.turnStart), batch.map((row) => row.turnEnd),
      batch.map((row) => row.text), batch.map((row) => row.indexed), batch.map((row) => row.hash),
    ]);
  }
}

/** Builds a stored session's passages again, under the same lock as a save. */
export async function reindexSessionPassages(runner: TenantRunner, context: TenantContext, sessionId: string): Promise<void> {
  await runner.inTenant(context, async (manager) => {
    await manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))", [context.tenantId, sessionId]);
    const source = await storedPassageSource(manager, context.tenantId, sessionId);
    if (source) await storePassages(manager, context.tenantId, sessionId, source);
  });
}

/**
 * A stored session in the shape the passage builder reads, with each block cut
 * to what a passage can use in the query itself. A session can hold hundreds
 * of megabytes of tool output, and reading it whole to keep 400 characters of
 * each output would hold all of it in memory.
 */
export async function storedPassageSource(manager: EntityManager, tenantId: string, sessionId: string): Promise<PassageSource | null> {
  const sessions: { title: string; summary: string | null; workspace: { path: string }; source: { tool: string }; createdAt: Date }[] = await manager.query(
    `SELECT title, summary, workspace, source, "capturedCreatedAt" AS "createdAt" FROM sessions WHERE "tenantId" = $1 AND id = $2`,
    [tenantId, sessionId]);
  const session = sessions[0];
  if (!session) return null;
  const blocks: { ordinal: number; role: string; kind: string | null; name: string | null; text: string | null }[] = await manager.query(`
    SELECT t.ordinal, t.role, b.kind, b.name, left(b.text, CASE b.kind WHEN 'text' THEN $3::int ELSE $4::int END) AS text
      FROM turns t
      LEFT JOIN content_blocks b ON b."turnId" = t.id AND b."tenantId" = t."tenantId" AND b."sessionId" = t."sessionId"
     WHERE t."tenantId" = $1 AND t."sessionId" = $2
     ORDER BY t.ordinal, b.ordinal
  `, [tenantId, sessionId, BLOCK_CHARACTERS.text, BLOCK_CHARACTERS.thinking]);
  const turns: PassageSourceTurn[] = [];
  let current: { ordinal: number; role: string; blocks: { kind: string; name: string | null; text: string | null }[] } | null = null;
  for (const row of blocks) {
    if (!current || current.ordinal !== row.ordinal) {
      current = { ordinal: row.ordinal, role: row.role, blocks: [] };
      turns.push(current);
    }
    if (row.kind) current.blocks.push({ kind: row.kind, name: row.name, text: row.text });
  }
  return {
    title: session.title,
    summary: session.summary,
    workspace: session.workspace,
    source: session.source,
    createdAt: new Date(session.createdAt).toISOString(),
    turns,
  };
}
