import type { Passage } from "./evidence.js";
import { DataSource } from "typeorm";
import type { ArchivedSession, SessionHeader, SessionStore, TenantContext } from "../archive-store.js";
import { isTeamVisible } from "../store/team-visibility.js";
import { hasUnindexedSessions } from "./indexed-tenants.js";
import { passageExcerpt } from "./passages/excerpt.js";
import { passageLexical } from "./passage-lexical.js";
import { UNINDEXED_SESSIONS_SQL, type SearchFilters } from "./session-filters.js";
import { sessionLexical } from "./session-lexical.js";

export type { SearchFilters } from "./session-filters.js";

export interface SearchCandidate {
  session: ArchivedSession | SessionHeader;
  score: number;
  highlight: string;
  /**
   * The turns of the passage that matched, when the match came from one. Kept
   * on the server, for a reranker and for quoting the turns around a hit. Not
   * part of the HTTP response.
   */
  turnStart?: number;
  turnEnd?: number;
  /**
   * The lexical hit holds every informative term of the query, so its rank
   * is a precise match rather than a partial one. Not part of the response.
   */
  precise?: boolean;
}

export interface TurnSpan { turnStart: number; turnEnd: number }

export interface SearchBackend {
  lexical(context: TenantContext, query: string, filters: SearchFilters, limit: number): Promise<SearchCandidate[]>;
  /** Turns to quote, best first. `near` is the span search ranked the session by, preferred when it has prose. */
  evidence?(context: TenantContext, id: string, terms: string[], maximum: number, near?: TurnSpan): Promise<Passage[]>;
  /** Whole sessions, turns included, for a caller that quotes them. */
  sessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]>;
}

export function words(value: string): string[] {
  return value.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}_-]+/gu) ?? [];
}

export function sessionText(session: ArchivedSession): string {
  return [session.title, session.summary ?? "", ...session.turns.flatMap((turn) => turn.blocks.map((block) => block.text ?? ""))].join("\n");
}

export function excerptAround(text: string, queryWords: readonly string[], maximum = 240): string {
  const lower = text.toLocaleLowerCase("en-US");
  const positions = queryWords.map((word) => lower.indexOf(word)).filter((position) => position >= 0);
  const first = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, first - Math.floor(maximum / 3));
  return text.slice(start, start + maximum).replace(/\s+/gu, " ").trim();
}

export class DeterministicLexicalBackend implements SearchBackend {
  constructor(private readonly store: SessionStore) {}

  sessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]> {
    return this.store.getSessions(context, sessionIds);
  }

  async lexical(context: TenantContext, query: string, filters: SearchFilters, limit: number): Promise<SearchCandidate[]> {
    const page = await this.store.listSessions(context, {
      limit: 100,
      ...(filters.agent ? { agent: filters.agent } : {}),
      ...(filters.workspace ? { workspace: filters.workspace } : {}),
      ...(filters.from ? { from: filters.from } : {}),
      ...(filters.to ? { to: filters.to } : {}),
    });
    const terms = [...new Set(words(query))].sort();
    const teamId = filters.teamId;
    const visible = teamId ? page.items.filter((session) => isTeamVisible(session.visibility, teamId)) : page.items;
    return visible.map((session) => {
      const text = sessionText(session);
      const documentWords = words(text);
      const frequencies = new Map<string, number>();
      for (const word of documentWords) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
      const matched = terms.reduce((sum, term) => sum + (frequencies.get(term) ?? 0), 0);
      const coverage = terms.length ? terms.filter((term) => frequencies.has(term)).length / terms.length : 0;
      return { session, score: matched + coverage, highlight: excerptAround(text, terms) };
    }).filter((candidate) => candidate.score > 0)
      .sort((left, right) => right.score - left.score || right.session.updatedAt.localeCompare(left.session.updatedAt) || left.session.id.localeCompare(right.session.id))
      .slice(0, limit);
  }
}

interface RankedHit { id: string; score: number; highlight: string; turnStart?: number; turnEnd?: number }

/** Each list's scores as a share of its best, so passage and session scores can be merged. */
function normalized(hits: readonly RankedHit[]): RankedHit[] {
  const best = Math.max(...hits.map((hit) => hit.score), Number.EPSILON);
  return hits.map((hit) => ({ ...hit, score: hit.score / best }));
}

export class PostgresFtsBackend implements SearchBackend {
  constructor(private readonly dataSource: DataSource, private readonly store: SessionStore) {}

  // Keep the sort narrow and quote only a bounded window. A single session
  // can contain hundreds of megabytes of tool output.
  async evidence(context: TenantContext, id: string, terms: string[], maximum: number, near?: TurnSpan): Promise<Passage[]> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [context.tenantId]);
      const rows: unknown = await manager.query(`
        WITH prose AS MATERIALIZED (
          SELECT t.ordinal, b.ordinal AS part, b.id, hit.matches, hit.pos
          FROM turns t JOIN content_blocks b ON b."turnId" = t.id
            AND b."tenantId" = t."tenantId" AND b."sessionId" = t."sessionId"
          CROSS JOIN LATERAL (
            SELECT count(at) AS matches, min(at) AS pos FROM (
              SELECT nullif(strpos(lower(b.text), term), 0) AS at FROM unnest($3::text[]) term
            ) positions
          ) hit
          WHERE t."tenantId" = $1 AND t."sessionId" = $2 AND t.role IN ('user', 'assistant')
            AND b.kind = 'text' AND b.text <> ''
            AND left(ltrim(b.text), 80) !~* '^(<environment_context>|<permissions instructions>|# AGENTS[.]md instructions)'
        ), best AS (
          SELECT * FROM prose
           ORDER BY coalesce(ordinal BETWEEN $5::int AND $6::int, false) DESC, matches DESC, ordinal, part LIMIT 1
        ), windowed AS (
          SELECT p.* FROM prose p, best
          WHERE (p.ordinal, p.part) >= (best.ordinal, best.part)
          ORDER BY p.ordinal, p.part LIMIT 8
        )
        SELECT w.ordinal, substr(b.text, CASE WHEN w.id = best.id
          THEN greatest(1, w.pos - $4::int / 4) ELSE 1 END, $4::int) AS text
        FROM windowed w JOIN content_blocks b ON b.id = w.id AND b."tenantId" = $1 AND b."sessionId" = $2
        CROSS JOIN best ORDER BY w.ordinal, w.part
      `, [context.tenantId, id, terms, maximum, near?.turnStart ?? null, near?.turnEnd ?? null]);
      return rows as Passage[];
    });
  }

  sessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]> {
    return this.store.getSessions(context, sessionIds);
  }

  /**
   * Ranks sessions by the passage that matches best, anywhere in the session,
   * and quotes that passage. Sessions the passage backfill has not reached yet
   * are searched the old way, by their one search document, and merged in.
   */
  async lexical(context: TenantContext, query: string, filters: SearchFilters, limit: number): Promise<SearchCandidate[]> {
    let precise = false;
    const ranked = await this.dataSource.transaction(async (manager): Promise<RankedHit[]> => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [context.tenantId]);
      const { hits, lexemes, precise: allTerms } = await passageLexical(manager, context.tenantId, query, filters, limit);
      precise = allTerms;
      const fromPassages: RankedHit[] = hits.map((hit) => ({
        id: hit.id,
        score: hit.score,
        highlight: hit.text ? passageExcerpt(hit.text, lexemes) : "",
        ...(hit.turnStart !== null && hit.turnEnd !== null ? { turnStart: hit.turnStart, turnEnd: hit.turnEnd } : {}),
      }));
      if (!await hasUnindexedSessions(manager, context.tenantId, "passages", UNINDEXED_SESSIONS_SQL)) return fromPassages;
      const fromSessions = await sessionLexical(manager, context.tenantId, query, [...new Set(words(query))], filters, limit);
      return [...normalized(fromPassages), ...normalized(fromSessions)]
        .sort((left, right) => right.score - left.score)
        .slice(0, limit);
    });
    // List rows only: the excerpt came from the passage, so the turns of every
    // hit would be loaded just to be counted.
    const hydrated = await this.store.getSessionHeaders(context, ranked.map((row) => row.id));
    const sessions = new Map(hydrated.map((session) => [session.id, session]));
    const candidates: SearchCandidate[] = [];
    for (const { id, score, highlight, ...turns } of ranked) {
      const session = sessions.get(id);
      if (session) candidates.push({ session, score, highlight: highlight || session.title, ...turns, ...(precise ? { precise } : {}) });
    }
    return candidates;
  }
}
