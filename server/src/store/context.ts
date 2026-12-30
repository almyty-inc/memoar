import type { RedactionStatus, Session } from "../../libs/canonical/src/generated.js";

/*
  One vocabulary for "has anyone looked at this yet", shared by sessions and by
  memory documents.

  It used to be spelled out here as a third copy of a list that also exists in
  the contract and in the Rust the agent is built from. Re-exporting the
  generated union means a status added to the model arrives here rather than
  being remembered about.
*/
export type { RedactionStatus };

export interface TenantContext {
  tenantId: string;
  userId: string;
  orgId?: string;
  teamId?: string;
  machineId?: string;
  scopes: readonly string[];
  authType: "browser" | "api_key" | "machine" | "dev" | "mcp";
  /**
   * The `auth_identities` row the caller authenticated with, when the
   * credential is one that can be revoked on its own — an API key today. The
   * MCP handshake records it in the token it mints, so revoking that one key
   * kills that one token.
   */
  credentialId?: string;
  /** The OAuth grant (connected app) an MCP token was issued under. */
  grantId?: string;
  /** The client name an MCP handshake token was minted for. */
  clientName?: string;
  /** Set for a request that arrived on the MCP endpoint, so a key used there is attributed to an agent. */
  viaMcp?: boolean;
}

export interface ArchivedSession extends Session {
  redactionStatus: RedactionStatus;
}

export interface SessionFilter {
  agent?: string;
  /** A session matches when its path contains any one of these. */
  workspace?: string | readonly string[];
  machineId?: string;
  model?: string;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit: number;
  /**
   * Sessions to leave out, applied before the count and the cursor so the
   * total and the pages agree. The list passes the sub-agents and the
   * continued parts it shows under another session.
   */
  excludeIds?: readonly string[];
}

/**
 * The workspace terms a filter names, without empty ones.
 *
 * A project is often several paths (a repository checked out twice, a
 * worktree), so the list asks for sessions in any of them at once.
 */
export function workspaceTerms(filter: Pick<SessionFilter, "workspace">): string[] {
  const value = filter.workspace;
  const terms = typeof value === "string" ? [value] : [...(value ?? [])];
  return terms.filter((term) => term !== "");
}

const PLACEHOLDER_WORKSPACES = new Set(["/memoar/no-workspace", "/memoar/imports"]);

/**
 * Whether a workspace path matches any of the filter terms, each a
 * case-insensitive substring. The paths of sessions without a project match
 * only a term starting with "/memoar/", as `workspaceMatchSql` reads in Postgres.
 */
export function workspaceMatches(path: string, terms: readonly string[]): boolean {
  const lowered = terms.map((term) => term.toLowerCase());
  if (PLACEHOLDER_WORKSPACES.has(path) && !lowered.some((term) => term.startsWith("/memoar/"))) return false;
  return lowered.some((term) => path.toLowerCase().includes(term));
}

export interface SessionPage {
  items: ArchivedSession[];
  /** How many sessions match the filter, not how many this page holds. */
  total: number;
  nextCursor: string | null;
}

/**
 * A session without its turns, plus the three facts a list row reads off them.
 *
 * A list used to hydrate every turn and block of every row to count them. One
 * session on dev had 16,668 turns, and a page of 100 took 16 seconds.
 */
export interface SessionHeader extends Omit<ArchivedSession, "turns"> {
  turnCount: number;
  firstTurnAt: string | null;
  lastTurnAt: string | null;
  /** Seconds between consecutive turns, counting only the gaps a person was plausibly there for. */
  activeSeconds: number;
  /** Turns that mark a compaction of the context inside this session. */
  compactions: number;
}

/** A session's header and one slice of its turns. */
export interface SessionTurnPage {
  header: SessionHeader;
  turns: ArchivedSession["turns"];
}

/** Every agent and project a tenant has sessions from, counted. */
export interface SessionFacetCounts {
  /** Most sessions first. */
  sources: { source: string; sessions: number }[];
  /** Most recently updated first. */
  workspaces: { path: string; sessions: number; lastUpdatedAt: string }[];
}

export interface SessionHeaderPage {
  items: SessionHeader[];
  total: number;
  nextCursor: string | null;
}
