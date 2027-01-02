import type { EntityManager } from "typeorm";
import { corpusTerms } from "./passages/term-stats.js";
import { atLeastQuery, BM25_B, BM25_K1, firstMinimumMatch, maximumScore, retrievalTerms, type CorpusTerms, type WeightedTerm } from "./passages/term-weights.js";
import { correctableTerms, lexemeQuery, parseQuery, type ParsedQuery } from "./passages/terms.js";
import type { WeightedLexeme } from "./passages/excerpt.js";
import { sessionConditions, type SearchFilters } from "./session-filters.js";
import { fullTextIndexUsable, rankInOneScan, SPREAD_BONUS, TITLE_BONUS, type TermList } from "./passage-rounds.js";

/** One session found through its passages, with the passage that matched best. */
export interface PassageHit {
  id: string;
  score: number;
  text: string | null;
  turnStart: number | null;
  turnEnd: number | null;
}

export interface PassageLexicalResult {
  hits: PassageHit[];
  /** The query's lexemes with their weights, for choosing the excerpt. */
  lexemes: WeightedLexeme[];
  /** Whether the hits hold every informative term of the query, not just some. */
  precise: boolean;
}

/**
 * The most matching passages one round scores. A round that matches more is
 * too broad for its ranking to mean much, and the rounds are built so that the
 * first ones are narrow: they ask for several rare terms together.
 */
const SCANNED_PASSAGES = 10_000;
/** Similar archive words tried for each misspelled query word. */
const CORRECTIONS_PER_WORD = 3;

interface Scoring { queries: string[]; weights: number[]; averageLength: number; maximum: number }
type Row = PassageHit & { matched: boolean };

/**
 * A passage's BM25 score as a share of the best a passage of average length
 * could reach. Term frequency is taken as one: a passage is at most 1,500
 * characters, where a second mention says little, and Postgres would have to
 * unpack every matching passage's positions to count them.
 */
function bm25Sql(scoring: Scoring, values: unknown[]): { cte: string; score: string } {
  values.push(scoring.queries, scoring.weights, scoring.averageLength, scoring.maximum);
  const [queries, weights, average, maximum] = [values.length - 3, values.length - 2, values.length - 1, values.length];
  return {
    cte: `terms AS MATERIALIZED (
      SELECT to_tsquery('simple', w.q) AS tq, w.weight FROM unnest($${queries}::text[], $${weights}::float8[]) AS w(q, weight)
    ),`,
    score: `(SELECT coalesce(sum(t.weight), 0) FROM terms t WHERE p.tsv @@ t.tq)
      * ${BM25_K1 + 1} / (1 + ${BM25_K1} * (1 - ${BM25_B} + ${BM25_B} * length(p.tsv) / $${average}::float8)) / $${maximum}::float8`,
  };
}

/**
 * Scores the passages that match a tsquery, keeps each session's best, and
 * returns the page. A session whose title resembles the query is a candidate
 * too, quoted from its first passage.
 */
async function runRound(manager: EntityManager, tenantId: string, raw: string, tsquery: string, scoring: Scoring | null, filters: SearchFilters, limit: number): Promise<Row[]> {
  const values: unknown[] = [tenantId];
  const conditions = sessionConditions(filters, values);
  values.push(tsquery);
  const query = `to_tsquery('simple', $${values.length})`;
  values.push(raw);
  const rawIndex = values.length;
  values.push(SCANNED_PASSAGES, limit);
  const [capIndex, limitIndex] = [values.length - 1, values.length];
  const bm25 = scoring ? bm25Sql(scoring, values) : { cte: "", score: `ts_rank_cd(p.tsv, ${query})` };
  const rows: (Row & { score: number | string })[] = await manager.query(`
    WITH ${bm25.cte} filtered AS MATERIALIZED (
      SELECT id, title, "capturedUpdatedAt" FROM sessions WHERE ${conditions.join(" AND ")}
    ), hits AS MATERIALIZED (
      SELECT p."sessionId", p.id, p.ordinal, ${bm25.score} AS rank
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

/** Keeps each session's best row across rounds. Scores are BM25 shares in every round, so they compare. */
function merge(into: Map<string, Row>, rows: readonly Row[]): void {
  for (const row of rows) {
    const current = into.get(row.id);
    if (!current || row.score > current.score || (row.matched && !current.matched)) into.set(row.id, row);
  }
}

function weightedLexemes(corpus: CorpusTerms): WeightedLexeme[] {
  return corpus.terms.flatMap((term) => term.term.lexemes.map((lexeme) => ({ lexeme, weight: term.idf })));
}

const matchedCount = (found: ReadonlyMap<string, Row>): number => [...found.values()].filter((row) => row.matched).length;

/**
 * The rounds one after another, one statement each. Each narrow round is a
 * quick lookup in the full-text index, so this is the fast way where Postgres
 * can use the index, and a scan of the whole archive per round where it cannot.
 */
async function runRounds(manager: EntityManager, tenantId: string, query: string, retrieval: readonly WeightedTerm[], first: number, scoring: Scoring, filters: SearchFilters, limit: number, found: Map<string, Row>): Promise<boolean> {
  let precise = false;
  for (let minimum = first; minimum >= 1; minimum -= 1) {
    const rows = await runRound(manager, tenantId, query, atLeastQuery(retrieval, minimum), scoring, filters, limit);
    merge(found, rows);
    if (minimum === retrieval.length && rows.some((row) => row.matched)) precise = true;
    if (matchedCount(found) >= limit) break;
  }
  return precise;
}

const termList = (terms: readonly WeightedTerm[]): TermList => ({ queries: terms.map((term) => term.term.tsquery), weights: terms.map((term) => term.idf) });

/**
 * Lexical search over passages, ranked by BM25.
 *
 * Passages are found by the query's rarest terms, in rounds from narrow to
 * broad: first the passages holding most of them, then fewer, until a page is
 * full. Every round scores with all the query's terms, common ones included
 * at their small weight, so the rounds merge into one ranking. A question in
 * full sentences is searched by its rare words and a short keyword query by
 * all of its words. Where the full-text index serves the app role the rounds
 * run one by one, and elsewhere in one reading of the passages, with the same
 * ranking. If nothing matches, the archive's words that look like the query's
 * longest words, for a misspelled query.
 */
export async function passageLexical(manager: EntityManager, tenantId: string, query: string, filters: SearchFilters, limit: number): Promise<PassageLexicalResult> {
  const parsed = parseQuery(query);
  if (parsed.terms.length === 0) return { hits: [], lexemes: [], precise: false };
  const corpus = await corpusTerms(manager, tenantId, parsed);
  const lexemes = weightedLexemes(corpus);
  const scoring: Scoring = {
    queries: corpus.terms.map((term) => term.term.tsquery),
    weights: corpus.terms.map((term) => term.idf),
    averageLength: Math.max(1, corpus.averageLength),
    maximum: maximumScore(corpus.terms),
  };
  const found = new Map<string, Row>();
  const indexed = await fullTextIndexUsable(manager);
  let precise = false;
  /** Finds passages by the rarest of `terms`, scores them with all, and returns the terms it found by. */
  const findBy = async (terms: readonly WeightedTerm[]): Promise<WeightedTerm[]> => {
    const retrieval = parsed.anyTerm ? [...terms] : retrievalTerms(terms);
    const first = parsed.anyTerm ? 1 : firstMinimumMatch(retrieval.length);
    if (indexed) {
      precise = await runRounds(manager, tenantId, query, retrieval, first, scoring, filters, limit, found);
    } else {
      const rows = await rankInOneScan(manager, tenantId, query, {
        retrieval: termList(retrieval), scoring: termList(corpus.terms), first, averageLength: scoring.averageLength, maximum: scoring.maximum,
      }, filters, limit);
      merge(found, rows);
      precise = rows.some((row) => row.complete);
    }
    return retrieval;
  };
  const rarest = new Set(await findBy(corpus.terms));
  let left = corpus.terms.filter((term) => !rarest.has(term));
  if (matchedCount(found) === 0) {
    const corrected = await corrections(manager, tenantId, parsed);
    if (corrected) {
      const fixed = await runRound(manager, tenantId, query, corrected, null, filters, limit);
      const extra = corrected.split(" | ").map((lexeme) => ({ lexeme, weight: 1 }));
      if (fixed.length > 0) return { hits: fixed, lexemes: [...lexemes, ...extra], precise: false };
    }
  }
  // A term the statistics do not know counts as rare, so the rarest terms of
  // a query can be ones no passage holds: a Korean word with its particle, a
  // Chinese character pair across two words. When they find nothing and no
  // spelling correction does either, the next rarest terms are tried.
  while (matchedCount(found) === 0 && left.length > 0) {
    const tried = new Set(await findBy(left));
    left = left.filter((term) => !tried.has(term));
  }
  const hits = [...found.values()].sort((left, right) => right.score - left.score || left.id.localeCompare(right.id)).slice(0, limit);
  return { hits, lexemes, precise };
}
