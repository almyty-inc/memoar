import type { EntityManager } from "typeorm";
import { allTermsQuery, correctableTerms, lexemeQuery, parseQuery, termQueries, type ParsedQuery } from "./passages/terms.js";
import { sessionConditions, type SearchFilters } from "./session-filters.js";

/** One session found through its passages, with the passage that matched best. */
export interface PassageHit {
  id: string;
  score: number;
  text: string | null;
  turnStart: number | null;
  turnEnd: number | null;
}

/**
 * The most matching passages one search ranks. A word in every passage of a
 * 300,000-passage archive took 0.4 s to rank at 20,000 and 1.3 s with an agent
 * filter, most of it reading rows. A query that matches more than this is too
 * broad for its ranking to mean much, and a narrower one is ranked whole.
 */
const MATCHED_PASSAGES = 4_000;
/**
 * The most passages counted for a term's rarity. Counting reads rows too, and
 * past this many a term is common, whatever the exact number.
 */
const COUNTED_PASSAGES = 2_000;
/** How much each further matching passage of a session adds: a little, on a log scale. */
const SPREAD_BONUS = 0.05;
/** How much a title that resembles the query adds. */
const TITLE_BONUS = 0.3;
/** Similar archive words tried for each misspelled query word. */
const CORRECTIONS_PER_WORD = 3;

interface Tier { tsquery: string; terms?: { queries: string[]; weights: number[] } }

/**
 * Ranks the passages that match a tsquery, keeps each session's best, and
 * returns the page. A session whose title resembles the query is a candidate
 * too, quoted from its first passage, as the session-level search did.
 */
async function runTier(manager: EntityManager, tenantId: string, raw: string, tier: Tier, filters: SearchFilters, limit: number): Promise<(PassageHit & { matched: boolean })[]> {
  const values: unknown[] = [tenantId];
  const conditions = sessionConditions(filters, values);
  values.push(tier.tsquery);
  const query = `to_tsquery('simple', $${values.length})`;
  values.push(raw);
  const rawIndex = values.length;
  values.push(MATCHED_PASSAGES, limit);
  const [capIndex, limitIndex] = [values.length - 1, values.length];
  let weighted = `ts_rank_cd(p.tsv, ${query})`;
  let termsCte = "";
  if (tier.terms) {
    values.push(tier.terms.queries, tier.terms.weights);
    termsCte = `terms AS MATERIALIZED (
      SELECT to_tsquery('simple', w.q) AS tq, w.weight FROM unnest($${values.length - 1}::text[], $${values.length}::float8[]) AS w(q, weight)
    ),`;
    weighted = `(SELECT coalesce(sum(t.weight), 0) FROM terms t WHERE p.tsv @@ t.tq) + 0.1 * ts_rank_cd(p.tsv, ${query})`;
  }
  const rows: { id: string; score: number; text: string | null; turnStart: number | null; turnEnd: number | null; matched: boolean }[] = await manager.query(`
    WITH ${termsCte} filtered AS MATERIALIZED (
      SELECT id, title, "capturedUpdatedAt" FROM sessions WHERE ${conditions.join(" AND ")}
    ), hits AS MATERIALIZED (
      SELECT p."sessionId", p.id, p.ordinal, ${weighted} AS rank
        FROM session_passages p
       WHERE p."tenantId" = $1 AND p.tsv @@ ${query} AND p."sessionId" IN (SELECT id FROM filtered)
       LIMIT $${capIndex}
    ), per_session AS (
      SELECT "sessionId" AS id, max(rank) AS best, count(*) AS n, (array_agg(id ORDER BY rank DESC, ordinal))[1] AS passage
        FROM hits GROUP BY "sessionId"
    ), scored AS (
      SELECT f.id, f."capturedUpdatedAt", ps.best + ${SPREAD_BONUS} * ln(ps.n) + ${TITLE_BONUS} * similarity(f.title, $${rawIndex}) AS score,
             ps.passage, true AS matched
        FROM per_session ps JOIN filtered f ON f.id = ps.id
      UNION ALL
      SELECT f.id, f."capturedUpdatedAt", ${TITLE_BONUS} * similarity(f.title, $${rawIndex}) AS score,
             (SELECT p.id FROM session_passages p WHERE p."tenantId" = $1 AND p."sessionId" = f.id AND p.ordinal = 0) AS passage,
             false AS matched
        FROM filtered f
       WHERE f.title % $${rawIndex} AND NOT EXISTS (SELECT 1 FROM hits h WHERE h."sessionId" = f.id)
    ), page AS (
      SELECT * FROM scored ORDER BY score DESC, "capturedUpdatedAt" DESC, id ASC LIMIT $${limitIndex}
    )
    SELECT page.id, page.score::float8 AS score, page.matched, p.text, p."turnStart", p."turnEnd"
      FROM page LEFT JOIN session_passages p ON p.id = page.passage AND p."tenantId" = $1
     ORDER BY page.score DESC, page."capturedUpdatedAt" DESC, page.id ASC
  `, values);
  return rows.map((row) => ({ ...row, score: Number(row.score) }));
}

/**
 * How rare each term is in the archive, as a BM25 weight. A term in most
 * passages ("the", "der", "и", "的") weighs almost nothing, in every language,
 * without a list of such words for each one. A term in no passage is left out,
 * and a very common one stops being a reason to match at all when the query
 * has rarer terms.
 */
async function termWeights(manager: EntityManager, tenantId: string, parsed: ParsedQuery): Promise<{ tsquery: string; queries: string[]; weights: number[] } | null> {
  const queries = termQueries(parsed);
  if (queries.length < 2) return null;
  const rows: { q: string; df: string; total: string }[] = await manager.query(`
    SELECT w.q, (SELECT count(*) FROM (
             SELECT 1 FROM session_passages p WHERE p."tenantId" = $1 AND p.tsv @@ to_tsquery('simple', w.q) LIMIT $3
           ) capped) AS df,
           greatest((SELECT reltuples FROM pg_class WHERE oid = 'session_passages'::regclass), 1) AS total
      FROM unnest($2::text[]) AS w(q)
  `, [tenantId, queries, COUNTED_PASSAGES]);
  const counted = rows.map((row) => ({ q: row.q, df: Number(row.df), total: Math.max(Number(row.total), Number(row.df)) }))
    .filter((row) => row.df > 0);
  if (counted.length === 0) return null;
  const weights = counted.map((row) => Math.log(1 + (row.total - row.df + 0.5) / (row.df + 0.5)));
  const rare = counted.filter((row) => row.df < COUNTED_PASSAGES);
  const matching = (rare.length > 0 ? rare : counted).map((row) => row.q);
  return { tsquery: matching.join(" | "), queries: counted.map((row) => row.q), weights };
}

/** Archive words that look like the query's longest words, for a query that matched nothing. */
async function corrections(manager: EntityManager, tenantId: string, parsed: ParsedQuery): Promise<string | null> {
  const words = correctableTerms(parsed);
  if (words.length === 0) return null;
  const rows: { term: string }[] = await manager.query(`
    SELECT c.term FROM unnest($2::text[]) AS w(word)
    CROSS JOIN LATERAL (
      SELECT term FROM passage_terms WHERE "tenantId" = $1 AND term % w.word AND term <> w.word
       ORDER BY similarity(term, w.word) DESC, term LIMIT ${CORRECTIONS_PER_WORD}
    ) c
  `, [tenantId, words]);
  const lexemes = [...new Set(rows.map((row) => lexemeQuery(row.term)).filter((term): term is string => term !== null))];
  return lexemes.length > 0 ? lexemes.join(" | ") : null;
}

/**
 * Lexical search over passages, most precise first.
 *
 * Every term in one passage first. If no passage has them all, any term,
 * weighted by how rare it is. If still nothing, the archive's words that look
 * like the query's longest words, for a misspelled query.
 */
export async function passageLexical(manager: EntityManager, tenantId: string, query: string, filters: SearchFilters, limit: number): Promise<{ hits: PassageHit[]; lexemes: string[] }> {
  const parsed = parseQuery(query);
  const lexemes = parsed.terms.flatMap((term) => term.lexemes);
  const strict = allTermsQuery(parsed);
  if (!strict) return { hits: [], lexemes };
  let rows = await runTier(manager, tenantId, query, { tsquery: strict }, filters, limit);
  if (rows.some((row) => row.matched)) return { hits: rows, lexemes };
  const weighted = parsed.anyTerm ? null : await termWeights(manager, tenantId, parsed);
  if (weighted) {
    rows = await runTier(manager, tenantId, query, { tsquery: weighted.tsquery, terms: weighted }, filters, limit);
    if (rows.some((row) => row.matched)) return { hits: rows, lexemes };
  }
  const corrected = await corrections(manager, tenantId, parsed);
  if (corrected) {
    const fixed = await runTier(manager, tenantId, query, { tsquery: corrected }, filters, limit);
    if (fixed.length > 0) return { hits: fixed, lexemes: [...lexemes, ...corrected.split(" | ")] };
  }
  return { hits: rows, lexemes };
}
