import type { EntityManager } from "typeorm";
import { sessionConditions, withoutPassageVectorsSql, type SearchFilters } from "./session-filters.js";

/** The dimension of the session-level vector column of the initial schema. */
export const SESSION_VECTOR_DIMENSIONS = 768;

export interface SemanticHit {
  id: string;
  score: number;
  text: string | null;
  turnStart?: number;
  turnEnd?: number;
}

/** Nearest passages read per search, and with a filter, which discards some after the scan. */
const NEAREST_PASSAGES = 200;
const NEAREST_FILTERED = 800;
/** How much each further near passage of a session adds: a little, on a log scale. */
const SPREAD_BONUS = 0.02;

/**
 * The lowest cosine similarity a semantic hit may have. Below it a hit is
 * noise: every passage is somewhat near every query, and an unrelated web
 * chat on the semantic list used to land between strong lexical matches.
 */
export function minimumSimilarity(env: Record<string, string | undefined> = process.env): number {
  const configured = Number(env.MEMOAR_SEMANTIC_MIN_SIMILARITY);
  return Number.isFinite(configured) && env.MEMOAR_SEMANTIC_MIN_SIMILARITY !== undefined ? configured : 0.3;
}

/**
 * Sessions by their nearest passages, each quoted from its nearest passage.
 *
 * The nearest-neighbour scan orders by distance alone, so its index serves it
 * (see `passageVectorIndexSql`), and the session filters apply to its result.
 * The dimension is the provider's and is written into the statement, because
 * a partial index is chosen only for a predicate it can see.
 */
export async function passageSemantic(manager: EntityManager, tenantId: string, vector: string, dimensions: number, key: string, filters: SearchFilters, limit: number, minimum: number): Promise<SemanticHit[]> {
  const size = Math.trunc(dimensions);
  const values: unknown[] = [tenantId];
  const conditions = sessionConditions(filters, values);
  const filtered = conditions.length > 1;
  const nearest = filtered ? NEAREST_FILTERED : NEAREST_PASSAGES;
  await manager.query("SELECT set_config('hnsw.ef_search', $1, true)", [String(nearest)]);
  values.push(key, vector, nearest, minimum, limit);
  const [keyIndex, vectorIndex, nearestIndex, minimumIndex, limitIndex] = [values.length - 4, values.length - 3, values.length - 2, values.length - 1, values.length];
  const rows: { id: string; score: number; text: string | null; turnStart: number | null; turnEnd: number | null }[] = await manager.query(`
    WITH nearest AS MATERIALIZED (
      SELECT p.id, p."sessionId", 1 - ((p.embedding::vector(${size})) <=> $${vectorIndex}::vector(${size})) AS similarity
        FROM session_passages p
       WHERE p."tenantId" = $1 AND p."embeddingDims" = ${size} AND p."embeddingKey" = $${keyIndex}
       ORDER BY (p.embedding::vector(${size})) <=> $${vectorIndex}::vector(${size})
       LIMIT $${nearestIndex}
    ), allowed AS (
      SELECT id FROM sessions WHERE ${conditions.join(" AND ")} AND id IN (SELECT "sessionId" FROM nearest)
    ), per_session AS (
      SELECT n."sessionId" AS id, max(n.similarity) AS best, count(*) AS n,
             (array_agg(n.id ORDER BY n.similarity DESC, n.id))[1] AS passage
        FROM nearest n JOIN allowed a ON a.id = n."sessionId"
       WHERE n.similarity >= $${minimumIndex}
       GROUP BY n."sessionId"
    ), page AS (
      SELECT id, best + ${SPREAD_BONUS} * ln(n) AS score, passage FROM per_session
       ORDER BY score DESC, id ASC LIMIT $${limitIndex}
    )
    SELECT page.id, page.score::float8 AS score, p.text, p."turnStart", p."turnEnd"
      FROM page JOIN session_passages p ON p.id = page.passage AND p."tenantId" = $1
     ORDER BY page.score DESC, page.id ASC
  `, values);
  return rows.map((row) => ({
    id: row.id, score: Number(row.score), text: row.text,
    ...(row.turnStart !== null && row.turnEnd !== null ? { turnStart: row.turnStart, turnEnd: row.turnEnd } : {}),
  }));
}

/**
 * The session-level vectors, for sessions the passage backfill has not reached.
 * The excerpt is read only for the nearest rows: selected beside the distance,
 * it was computed for every row before the sort.
 */
export async function sessionSemantic(manager: EntityManager, tenantId: string, vector: string, filters: SearchFilters, limit: number, minimum: number): Promise<SemanticHit[]> {
  const values: unknown[] = [tenantId];
  const conditions = [...sessionConditions(filters, values), "embedding IS NOT NULL", withoutPassageVectorsSql(SESSION_VECTOR_DIMENSIONS)];
  values.push(vector, limit, minimum);
  const rows: { id: string; score: string; text: string | null }[] = await manager.query(`
    WITH nearest AS (
      SELECT id, 1 - (embedding <=> $${values.length - 2}::vector) AS score
      FROM sessions
      WHERE ${conditions.join(" AND ")}
      ORDER BY embedding <=> $${values.length - 2}::vector
      LIMIT $${values.length - 1}
    )
    SELECT nearest.id, nearest.score, left(s."searchDocument", 2400) AS text
    FROM nearest JOIN sessions s ON s.id = nearest.id AND s."tenantId" = $1
    WHERE nearest.score >= $${values.length}
  `, values);
  return rows.map((row) => ({ id: row.id, score: Number(row.score), text: row.text }));
}
