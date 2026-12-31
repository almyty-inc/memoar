import { likePattern, workspaceMatchSql } from "../store/postgres/runner.js";
import { teamVisibilitySql } from "../store/team-visibility.js";

export interface SearchFilters {
  agent?: string;
  workspace?: string;
  from?: Date;
  to?: Date;
  /**
   * Set only by the team fan-out, which runs this query once inside each member
   * tenant. Present, it confines results to sessions actually widened to that
   * team — the one clause standing between a teammate and a member's private
   * archive, since RLS is satisfied for every row of the tenant being searched.
   */
  teamId?: string;
}

/**
 * The conditions on `sessions` columns a search's filters ask for, with their
 * values appended to `values`. `$1` is always the tenant. Every session is a
 * candidate unless a filter the person set rules it out: search excludes no
 * source, kind or sub-agent of its own accord.
 */
export function sessionConditions(filters: SearchFilters, values: unknown[]): string[] {
  const conditions = ["\"tenantId\" = $1"];
  if (filters.agent) { values.push(filters.agent); conditions.push(`source ->> 'tool' = $${values.length}`); }
  if (filters.workspace) { values.push(likePattern(filters.workspace)); conditions.push(workspaceMatchSql("workspace ->> 'path'", `$${values.length}`, [filters.workspace])); }
  if (filters.from) { values.push(filters.from); conditions.push(`"capturedUpdatedAt" >= $${values.length}`); }
  if (filters.to) { values.push(filters.to); conditions.push(`"capturedUpdatedAt" <= $${values.length}`); }
  if (filters.teamId) { values.push(filters.teamId); conditions.push(teamVisibilitySql(values.length)); }
  return conditions;
}

/** Whether any session of the tenant has no passages yet, so the session-level search still has work. */
export const UNINDEXED_SESSIONS_SQL = `SELECT EXISTS (
  SELECT 1 FROM sessions s WHERE s."tenantId" = $1
     AND NOT EXISTS (SELECT 1 FROM session_passages p WHERE p."sessionId" = s.id)
) AS unindexed`;

/** The condition, on an unaliased `sessions`, that a session has no passages yet. */
export const WITHOUT_PASSAGES_SQL = "NOT EXISTS (SELECT 1 FROM session_passages p WHERE p.\"sessionId\" = sessions.id)";

/**
 * The condition that a session has no passage vectors of this dimension. A
 * save writes passages before the pipeline embeds them, and passages saved
 * before a provider was set have none, so for semantic search a session with
 * passages is not yet indexed.
 */
export function withoutPassageVectorsSql(dimensions: number, alias = "sessions"): string {
  return `NOT EXISTS (SELECT 1 FROM session_passages p WHERE p."sessionId" = ${alias}.id AND p."embeddingDims" = ${Math.trunc(dimensions)})`;
}

/** Whether any session of the tenant lacks passage vectors of this dimension. */
export function unembeddedSessionsSql(dimensions: number): string {
  return `SELECT EXISTS (SELECT 1 FROM sessions s WHERE s."tenantId" = $1 AND ${withoutPassageVectorsSql(dimensions, "s")}) AS unindexed`;
}
