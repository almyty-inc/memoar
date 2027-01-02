import type { EntityManager } from "typeorm";
import { BM25_B, BM25_K1 } from "./passages/term-weights.js";
import { sessionConditions, type SearchFilters } from "./session-filters.js";

/** Terms as tsquery fragments, each with its BM25 weight. */
export interface TermList { readonly queries: readonly string[]; readonly weights: readonly number[] }

export interface RoundsQuery {
  /** The rare terms passages are found by. */
  readonly retrieval: TermList;
  /** Every term of the query, for the score. */
  readonly scoring: TermList;
  /** How many retrieval terms the narrowest round asks for. */
  readonly first: number;
  readonly averageLength: number;
  /** The best score a passage of average length could reach. */
  readonly maximum: number;
}

export interface RoundsRow {
  id: string;
  score: number;
  text: string | null;
  turnStart: number | null;
  turnEnd: number | null;
  /** Found through a passage, not only through a title that resembles the query. */
  matched: boolean;
  /** Its best passage holds every retrieval term. */
  complete: boolean;
}

/** The most passages scored, the ones holding the most retrieval terms. A broader match says little. */
const SCORED_PASSAGES = 10_000;
/** How much each further matching passage of a session adds: a little, on a log scale. */
export const SPREAD_BONUS = 0.05;
/** How much a title that resembles the query adds. */
export const TITLE_BONUS = 0.3;

let indexUsable: Promise<boolean> | null = null;

/**
 * Whether Postgres can use the full-text index for the app role. Under forced
 * row-level security it can only when `ts_match_vq`, the function behind
 * `@@`, is marked leakproof, which needs a superuser (see the migration
 * `FullTextUnderRls`). A database migrated by another role searches by
 * scanning. Read once per process.
 */
export function fullTextIndexUsable(manager: EntityManager): Promise<boolean> {
  indexUsable ??= manager.query(`SELECT proleakproof AS leakproof FROM pg_proc WHERE oid = 'ts_match_vq(tsvector, tsquery)'::regprocedure`)
    .then((rows: { leakproof: boolean }[]) => rows[0]?.leakproof === true, () => { indexUsable = null; return false; });
  return indexUsable;
}

/** Reads the setting again on the next search, after it was changed. */
export function forgetFullTextIndexUsable(): void {
  indexUsable = null;
}

/**
 * `(p.v @@ q.r[1])::int + ...`, or the weighted sum for the score. Weights are
 * numbers from the statistics. `p.v` is the passage's vector read once: every
 * `@@` on the stored column would decompress it again.
 */
function heldSql(count: number, array: "r" | "s", weights?: readonly number[]): string {
  const parts = Array.from({ length: count }, (_, index) => (weights
    ? `CASE WHEN p.v @@ q.${array}[${index + 1}] THEN ${Number(weights[index]).toFixed(6)} ELSE 0 END`
    : `(p.v @@ q.${array}[${index + 1}])::int`));
  return parts.length > 0 ? `(${parts.join(" + ")})` : "0";
}

/**
 * Narrow-to-broad lexical rounds, in one reading of the passages.
 *
 * Every passage holding any retrieval term is read once, and how many of them
 * it holds is counted. The rounds a search would have run one after another,
 * first the passages holding `first` of the terms, then fewer, until `limit`
 * sessions are found, reduce to one threshold: the most terms that still find
 * a full page, or one. The passages at or above it are scored with BM25 over
 * every query term as a share of `maximum`, with term frequency taken as one.
 * A session ranks by its best passage, plus a little for every further one
 * and for a title that resembles the query. A session whose title resembles
 * the query is a candidate too, quoted from its first passage.
 *
 * Reading once matters where Postgres cannot use the full-text index for the
 * app role, which is the case under row-level security unless `@@` is marked
 * leakproof: there every round was a scan of the whole archive.
 */
export async function rankInOneScan(manager: EntityManager, tenantId: string, raw: string, search: RoundsQuery, filters: SearchFilters, limit: number): Promise<RoundsRow[]> {
  const values: unknown[] = [tenantId];
  const conditions = sessionConditions(filters, values);
  const at = (value: unknown): string => { values.push(value); return `$${values.length}`; };
  const any = at(search.retrieval.queries.join(" | "));
  const [rq, sq, first, all] = [at(search.retrieval.queries), at(search.scoring.queries), at(search.first), at(search.retrieval.queries.length)];
  const [average, maximum, title, scored, page] = [at(search.averageLength), at(search.maximum), at(raw), at(SCORED_PASSAGES), at(limit)];
  const held = heldSql(search.retrieval.queries.length, "r");
  const weight = heldSql(search.scoring.queries.length, "s", search.scoring.weights);
  const rows: (RoundsRow & { score: number | string })[] = await manager.query(`
    WITH q AS MATERIALIZED (
      SELECT array(SELECT to_tsquery('simple', x) FROM unnest(${rq}::text[]) WITH ORDINALITY AS u(x, i) ORDER BY i) AS r,
             array(SELECT to_tsquery('simple', x) FROM unnest(${sq}::text[]) WITH ORDINALITY AS u(x, i) ORDER BY i) AS s
    ), filtered AS MATERIALIZED (
      SELECT id, title, "capturedUpdatedAt" FROM sessions WHERE ${conditions.join(" AND ")}
    ), holding AS MATERIALIZED (
      SELECT p.id, p."sessionId", ${held} AS held
        FROM (SELECT p.id, p."sessionId", p.tsv || ''::tsvector AS v FROM session_passages p
               WHERE p."tenantId" = $1 AND p.tsv @@ to_tsquery('simple', ${any}) OFFSET 0) p CROSS JOIN q
    ), matched AS MATERIALIZED (
      SELECT h.* FROM holding h JOIN filtered f ON f.id = h."sessionId"
    ), threshold AS (
      SELECT coalesce(max(k), 1) AS k FROM generate_series(1, ${first}::int) AS k
       WHERE (SELECT count(*) FROM (SELECT 1 FROM matched GROUP BY "sessionId" HAVING max(held) >= k) enough) >= ${page}
    ), kept AS MATERIALIZED (
      SELECT m.* FROM matched m, threshold t WHERE m.held >= t.k ORDER BY m.held DESC, m.id LIMIT ${scored}
    ), hits AS MATERIALIZED (
      SELECT p."sessionId", p.id, p.ordinal, p.held,
             ${weight} * ${BM25_K1 + 1} / (1 + ${BM25_K1} * (1 - ${BM25_B} + ${BM25_B} * length(p.v) / ${average}::float8)) / ${maximum}::float8 AS rank
        FROM (SELECT s."sessionId", s.id, s.ordinal, k.held, s.tsv || ''::tsvector AS v
                FROM kept k JOIN session_passages s ON s.id = k.id AND s."tenantId" = $1 OFFSET 0) p CROSS JOIN q
    ), per_session AS (
      SELECT "sessionId" AS id, max(rank) AS best, count(*) AS n, bool_or(held >= ${all}) AS complete,
             (array_agg(id ORDER BY rank DESC, ordinal))[1] AS passage
        FROM hits GROUP BY "sessionId"
    ), scored AS (
      SELECT f.id, f."capturedUpdatedAt", ps.best + ${SPREAD_BONUS} * ln(ps.n) + ${TITLE_BONUS} * similarity(f.title, ${title}) AS score,
             ps.passage, true AS matched, ps.complete
        FROM per_session ps JOIN filtered f ON f.id = ps.id
      UNION ALL
      SELECT f.id, f."capturedUpdatedAt", ${TITLE_BONUS} * similarity(f.title, ${title}) AS score,
             (SELECT p.id FROM session_passages p WHERE p."tenantId" = $1 AND p."sessionId" = f.id AND p.ordinal = 0) AS passage,
             false AS matched, false AS complete
        FROM filtered f
       WHERE f.title % ${title} AND NOT EXISTS (SELECT 1 FROM hits h WHERE h."sessionId" = f.id)
    ), page AS (
      SELECT * FROM scored ORDER BY score DESC, "capturedUpdatedAt" DESC, id ASC LIMIT ${page}
    )
    SELECT page.id, page.score::float8 AS score, page.matched, page.complete, p.text, p."turnStart", p."turnEnd"
      FROM page LEFT JOIN session_passages p ON p.id = page.passage AND p."tenantId" = $1
     ORDER BY page.score DESC, page."capturedUpdatedAt" DESC, page.id ASC
  `, values);
  return rows.map((row) => ({ ...row, score: Number(row.score) }));
}
