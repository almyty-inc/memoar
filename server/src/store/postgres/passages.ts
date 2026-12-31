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
 * its vector, so only new passages are embedded again. Returns the ids of the
 * rows written.
 */
export async function storePassages(manager: EntityManager, tenantId: string, sessionId: string, session: PassageSource): Promise<string[]> {
  const rows = rowsOf(session);
  const stored: { ordinal: number; contentHash: string }[] = await manager.query(
    `SELECT ordinal, "contentHash" FROM session_passages WHERE "tenantId" = $1 AND "sessionId" = $2`, [tenantId, sessionId]);
  const kept = new Map(stored.map((row) => [row.ordinal, row.contentHash]));
  const changed = rows.filter((row) => kept.get(row.ordinal) !== row.hash);
  if (changed.length === 0 && stored.length === rows.length) return [];
  await manager.query(
    `DELETE FROM session_passages WHERE "tenantId" = $1 AND "sessionId" = $2 AND (ordinal >= $3 OR ordinal = ANY($4::int[]))`,
    [tenantId, sessionId, rows.length, changed.map((row) => row.ordinal)],
  );
  const ids: string[] = [];
  for (const batch of batches(changed)) {
    const inserted: { id: string }[] = await manager.query(`
      INSERT INTO session_passages ("sessionId", "tenantId", ordinal, "turnStart", "turnEnd", text, tsv, "contentHash", "builderVersion")
      SELECT $1, $2, x.ordinal, x.start, x.finish, x.text, to_tsvector('simple', x.indexed), x.hash, $3
        FROM unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[]) AS x(ordinal, start, finish, text, indexed, hash)
      RETURNING id
    `, [
      sessionId, tenantId, PASSAGE_BUILDER_VERSION,
      batch.map((row) => row.ordinal), batch.map((row) => row.turnStart), batch.map((row) => row.turnEnd),
      batch.map((row) => row.text), batch.map((row) => row.indexed), batch.map((row) => row.hash),
    ]);
    ids.push(...inserted.map((row) => String(row.id)));
  }
  return ids;
}

/**
 * Adds the words of new passages to the archive's vocabulary, for the
 * misspelling fallback. Words only: no digits, which are mostly hashes and
 * ids, and nothing a misspelling fallback would ever suggest. In sorted order,
 * so two saves adding the same new words wait for each other and never
 * deadlock.
 */
export async function storeTerms(manager: EntityManager, tenantId: string, passageIds: readonly string[]): Promise<void> {
  if (passageIds.length === 0) return;
  await manager.query(`
    INSERT INTO passage_terms ("tenantId", term)
    SELECT DISTINCT $1::uuid, word
      FROM session_passages p CROSS JOIN LATERAL unnest(tsvector_to_array(p.tsv)) AS word
     WHERE p."tenantId" = $1 AND p.id = ANY($2::bigint[])
       AND length(word) BETWEEN 4 AND 32 AND word ~ '^[a-z]+$'
     ORDER BY 2
    ON CONFLICT DO NOTHING
  `, [tenantId, passageIds]);
}

/**
 * The words of new passages, in their own transaction after the save. The
 * vocabulary only serves the misspelling fallback, so a failure to extend it
 * must not fail the save, and holding its row locks inside the save would make
 * concurrent saves of different sessions wait on shared new words.
 */
export async function storeVocabulary(runner: TenantRunner, context: TenantContext, passageIds: readonly string[]): Promise<void> {
  if (passageIds.length === 0) return;
  try {
    await runner.inTenant(context, (manager) => storeTerms(manager, context.tenantId, passageIds));
  } catch {
    // Search still matches every word. Only suggestions for misspellings miss these.
  }
}

/** Builds a stored session's passages again, under the same lock as a save. */
export async function reindexSessionPassages(runner: TenantRunner, context: TenantContext, sessionId: string): Promise<void> {
  const written = await runner.inTenant(context, async (manager) => {
    await manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))", [context.tenantId, sessionId]);
    const source = await storedPassageSource(manager, context.tenantId, sessionId);
    return source ? storePassages(manager, context.tenantId, sessionId, source) : [];
  });
  await storeVocabulary(runner, context, written);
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
