import type { EntityManager } from "typeorm";
import { sessionConditions, WITHOUT_PASSAGES_SQL, type SearchFilters } from "./session-filters.js";

/** How many ranked candidates to rescore before returning the requested page. */
const CANDIDATE_FACTOR = 8;
const MINIMUM_CANDIDATES = 200;
/**
 * The most matches whose document is ranked. Ranking decompresses each
 * matching document, about four milliseconds apiece for a long session, so a
 * one-word query matching a thousand sessions took four seconds to rank.
 */
const RANKED_MATCHES = 200;
/**
 * How much of a search document the excerpt reads, starting a little before
 * the first literal hit. ts_headline parses all the text it is given, and a
 * long session's document runs to almost a megabyte.
 */
const EXCERPT_WINDOW = 20_000;
const EXCERPT_LEAD = 2_000;

export interface SessionHit { id: string; score: number; highlight: string }

/**
 * The session-level search, for sessions the passage backfill has not reached.
 *
 * It reads the one search document each session has, the first megabyte of
 * its text, so it is kept only until every session has passages: the caller
 * runs it only while some session has none, and it looks at those sessions
 * only.
 *
 * The document match and the title match are separate branches, so the
 * full-text branch can use its GIN index, and only the most recent matches
 * are ranked, because ranking reads each matching document.
 */
export async function sessionLexical(manager: EntityManager, tenantId: string, query: string, literalWords: readonly string[], filters: SearchFilters, limit: number): Promise<SessionHit[]> {
  const values: unknown[] = [tenantId, query];
  const conditions = [...sessionConditions(filters, values), WITHOUT_PASSAGES_SQL];
  values.push(Math.max(limit * CANDIDATE_FACTOR, MINIMUM_CANDIDATES));
  const candidateLimitIndex = values.length;
  values.push(limit);
  const pageLimitIndex = values.length;
  values.push(RANKED_MATCHES);
  const rankedIndex = values.length;
  values.push([...literalWords]);
  // Plain excerpts: empty selectors keep ts_headline from adding <b> markers,
  // which the client would show literally. Highlighting is the client's.
  const rows: { id: string; score: string; highlight: string }[] = await manager.query(`
    WITH matched AS (
      SELECT id, "capturedUpdatedAt" FROM sessions
       WHERE ${conditions.join(" AND ")} AND "searchVector" @@ websearch_to_tsquery('english', $2)
      UNION
      SELECT id, "capturedUpdatedAt" FROM sessions
       WHERE ${conditions.join(" AND ")} AND title % $2
    ), recent AS (
      SELECT id FROM matched ORDER BY "capturedUpdatedAt" DESC, id ASC LIMIT $${rankedIndex}
    ), candidates AS (
      SELECT s.id, s.title, s."capturedUpdatedAt",
        ts_rank_cd(s."searchVector", websearch_to_tsquery('english', $2)) AS rank
      FROM recent JOIN sessions s ON s.id = recent.id AND s."tenantId" = $1
      ORDER BY rank DESC, s."capturedUpdatedAt" DESC, s.id ASC
      LIMIT $${candidateLimitIndex}
    ), page AS (
      SELECT id, "capturedUpdatedAt", rank + similarity(title, $2) AS score
      FROM candidates
      ORDER BY score DESC, "capturedUpdatedAt" DESC, id ASC
      LIMIT $${pageLimitIndex}
    )
    SELECT page.id, page.score,
      ts_headline('english', substr(s."searchDocument", greatest(1, coalesce(hit.at, 1) - ${EXCERPT_LEAD}), ${EXCERPT_WINDOW}),
        websearch_to_tsquery('english', $2), 'MaxWords=36, MinWords=12, StartSel="", StopSel=""') AS highlight
    FROM page
    JOIN sessions s ON s.id = page.id AND s."tenantId" = $1
    CROSS JOIN LATERAL (
      SELECT min(nullif(strpos(lower(s."searchDocument"), term), 0)) AS at FROM unnest($${values.length}::text[]) AS term
    ) hit
    ORDER BY page.score DESC, page."capturedUpdatedAt" DESC, page.id ASC
  `, values);
  return rows.map((row) => ({ id: row.id, score: Number(row.score), highlight: row.highlight }));
}
