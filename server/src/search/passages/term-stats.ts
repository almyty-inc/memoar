import type { EntityManager } from "typeorm";
import { lexemesToCount, weighTerms, type CorpusTerms, type LexemeCounts } from "./term-weights.js";
import type { ParsedQuery } from "./terms.js";

/**
 * Per-archive term statistics for BM25: how many passages hold each lexeme,
 * how many passages there are, and how long they are on average.
 *
 * They are a snapshot, rebuilt in the background (see `refreshTermStatistics`)
 * and not maintained on every save: a counter row per common word, updated by
 * every save, would make concurrent saves of one archive queue behind each
 * other. Rarity changes slowly, and a word newer than the snapshot is rare by
 * definition, which is how an unknown word is weighed.
 */

/** Past this many passages a lexeme's count is not worth reading exactly for a live estimate. */
const LIVE_COUNT_CAP = 2_000;
/** Lexemes in fewer passages are not stored: unknown words count as rare anyway. */
const SMALLEST_STORED_COUNT = 2;
/** Longer lexemes are hashes and encoded data, rare whatever their count. */
const LONGEST_STORED_LEXEME = 64;

interface Snapshot { passages: number; averageLength: number }

async function snapshotOf(manager: EntityManager, tenantId: string): Promise<Snapshot | null> {
  const rows: { passages: number; averageLength: number }[] = await manager.query(
    `SELECT passages, "averageLength" FROM passage_stats WHERE "tenantId" = $1`, [tenantId]);
  const row = rows[0];
  return row && row.passages > 0 ? { passages: Number(row.passages), averageLength: Number(row.averageLength) } : null;
}

async function storedCounts(manager: EntityManager, tenantId: string, exact: string[], prefixes: string[]): Promise<LexemeCounts> {
  const rows: { kind: "exact" | "prefix"; lexeme: string; df: string }[] = await manager.query(`
    SELECT 'exact' AS kind, w AS lexeme,
           coalesce((SELECT s.df FROM passage_term_stats s WHERE s."tenantId" = $1 AND s.term = w), 0) AS df
      FROM unnest($2::text[]) AS w
    UNION ALL
    SELECT 'prefix', w,
           coalesce((SELECT sum(s.df) FROM passage_term_stats s
                      WHERE s."tenantId" = $1 AND s.term >= w AND s.term < w || chr(1114111)), 0)
      FROM unnest($3::text[]) AS w
  `, [tenantId, exact, prefixes]);
  return countsOf(rows);
}

function countsOf(rows: readonly { kind: "exact" | "prefix"; lexeme: string; df: string | number }[]): LexemeCounts {
  const exact = new Map<string, number>();
  const prefixes = new Map<string, number>();
  for (const row of rows) (row.kind === "exact" ? exact : prefixes).set(row.lexeme, Number(row.df));
  return { exact, prefixes };
}

/**
 * Counts read from the passages themselves, for an archive whose snapshot is
 * not built yet. Each count stops at a cap, past which a word is common
 * whatever its exact count.
 */
async function liveCounts(manager: EntityManager, tenantId: string, exact: string[], prefixes: string[]): Promise<LexemeCounts> {
  const rows: { kind: "exact" | "prefix"; lexeme: string; df: string }[] = await manager.query(`
    SELECT w.kind, w.lexeme, (SELECT count(*) FROM (
             SELECT 1 FROM session_passages p
              WHERE p."tenantId" = $1 AND p.tsv @@ to_tsquery('simple', CASE w.kind WHEN 'prefix' THEN w.lexeme || ':*' ELSE w.lexeme END)
              LIMIT $4
           ) capped) AS df
      FROM (SELECT 'exact' AS kind, unnest($2::text[]) AS lexeme UNION ALL SELECT 'prefix', unnest($3::text[])) AS w
  `, [tenantId, exact, prefixes, LIVE_COUNT_CAP]);
  return countsOf(rows);
}

async function liveSnapshot(manager: EntityManager, tenantId: string): Promise<Snapshot> {
  const rows: { passages: string; averageLength: string | null }[] = await manager.query(`
    SELECT (SELECT count(*) FROM session_passages WHERE "tenantId" = $1) AS passages,
           (SELECT avg(length(tsv)) FROM (SELECT tsv FROM session_passages WHERE "tenantId" = $1 LIMIT 500) sample) AS "averageLength"
  `, [tenantId]);
  return { passages: Math.max(1, Number(rows[0]?.passages ?? 1)), averageLength: Math.max(1, Number(rows[0]?.averageLength ?? 1)) };
}

/** The weights of a query's terms in one archive, from its snapshot or, lacking one, from live counts. */
export async function corpusTerms(manager: EntityManager, tenantId: string, parsed: ParsedQuery): Promise<CorpusTerms> {
  const { exact, prefixes } = lexemesToCount(parsed);
  const snapshot = await snapshotOf(manager, tenantId);
  const stats = snapshot ?? await liveSnapshot(manager, tenantId);
  const counts = snapshot
    ? await storedCounts(manager, tenantId, exact, prefixes)
    : await liveCounts(manager, tenantId, exact, prefixes);
  return { passages: stats.passages, averageLength: stats.averageLength, terms: weighTerms(parsed, counts, stats.passages) };
}

/**
 * Rebuilds one archive's snapshot in one transaction, so searches read the
 * old one until the new one is complete. The counting is a grouped scan of
 * every passage's lexemes, which spills to disk rather than holding the
 * vocabulary in memory.
 */
export async function refreshTermStatistics(manager: EntityManager, tenantId: string): Promise<{ passages: number; terms: number }> {
  await manager.query(`DELETE FROM passage_term_stats WHERE "tenantId" = $1`, [tenantId]);
  const inserted: { terms: string }[] = await manager.query(`
    WITH stored AS (
      INSERT INTO passage_term_stats ("tenantId", term, df)
      SELECT $1, word, count(*) FROM session_passages p CROSS JOIN LATERAL unnest(tsvector_to_array(p.tsv)) AS word
       WHERE p."tenantId" = $1 AND length(word) <= ${LONGEST_STORED_LEXEME}
       GROUP BY word HAVING count(*) >= ${SMALLEST_STORED_COUNT}
      RETURNING 1
    )
    SELECT count(*) AS terms FROM stored
  `, [tenantId]);
  const totals: { passages: string; averageLength: string | null }[] = await manager.query(`
    INSERT INTO passage_stats ("tenantId", passages, "averageLength", "refreshedAt")
    SELECT $1, count(*), coalesce(avg(length(tsv)), 0), now() FROM session_passages WHERE "tenantId" = $1
    ON CONFLICT ("tenantId") DO UPDATE SET passages = excluded.passages, "averageLength" = excluded."averageLength", "refreshedAt" = excluded."refreshedAt"
    RETURNING passages, "averageLength"
  `, [tenantId]);
  return { passages: Number(totals[0]?.passages ?? 0), terms: Number(inserted[0]?.terms ?? 0) };
}

/**
 * Whether an archive's snapshot is missing or has drifted: more than a tenth
 * more or fewer passages than it counted. Rarity moves slowly, so a snapshot
 * within that is left alone.
 */
export async function termStatisticsStale(manager: EntityManager, tenantId: string): Promise<boolean> {
  const rows: { stored: string | null; current: string }[] = await manager.query(`
    SELECT (SELECT passages FROM passage_stats WHERE "tenantId" = $1) AS stored,
           (SELECT count(*) FROM session_passages WHERE "tenantId" = $1) AS current
  `, [tenantId]);
  const stored = rows[0]?.stored === null || rows[0]?.stored === undefined ? null : Number(rows[0].stored);
  const current = Number(rows[0]?.current ?? 0);
  if (current === 0) return false;
  return stored === null || Math.abs(current - stored) > stored * 0.1;
}
