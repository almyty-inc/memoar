import type { TenantContext } from "./context.js";

export type CommitLinkOrigin = "detected" | "trace-record" | "checkpoint";

export interface CommitLinkFile {
  path: string;
  ranges: { startLine: number; endLine: number }[];
}

/** One link as the capture agent sends it, once its session is resolved. */
export interface CommitLinkInput {
  commitSha: string;
  repository: string | null;
  committedAt: Date;
  turnsFrom: Date | null;
  turnsTo: Date | null;
  files: CommitLinkFile[];
  pullRequests: string[];
  origin: CommitLinkOrigin;
  trace: Record<string, unknown> | null;
}

/** A stored link, as `CommitLink` in the contract. */
export interface StoredCommitLink {
  sessionId: string;
  commitSha: string;
  repository: string | null;
  committedAt: string;
  turnRange: { firstOrdinal: number; lastOrdinal: number } | null;
  files: CommitLinkFile[];
  pullRequests: string[];
  origin: CommitLinkOrigin;
  trace?: Record<string, unknown>;
}

/** A lookup by commit id prefix, review URL, or both, optionally in one repository. */
export interface CommitLinkQuery {
  commit?: string;
  pr?: string;
  repository?: string;
  limit: number;
}

export interface CommitLinks {
  /**
   * The session a tool's native session id maps to, or null. With a machine
   * in the context, only a session that machine captured.
   */
  resolve(context: TenantContext, tool: string, nativeSessionId: string): Promise<string | null>;
  /** Stores a link. Sending the same session and commit again replaces it. */
  put(context: TenantContext, sessionId: string, link: CommitLinkInput): Promise<void>;
  /** The session's links, oldest commit first. */
  forSession(context: TenantContext, sessionId: string): Promise<StoredCommitLink[]>;
  /** Links matching the query, newest commit first. */
  find(context: TenantContext, query: CommitLinkQuery): Promise<StoredCommitLink[]>;
}

/**
 * The turns in progress while the commit was made: from the turn under way
 * when the window opened to the last turn that began before it closed. A
 * window that is one instant, a commit between two turns, names the turn
 * before it. Null without a window or without a turn that began in time.
 */
export function turnRangeOf(
  turns: readonly { ordinal: number; createdAt: string }[],
  from: Date | null,
  to: Date | null,
): StoredCommitLink["turnRange"] {
  if (!from || !to) return null;
  const at = (turn: { createdAt: string }) => new Date(turn.createdAt).valueOf();
  let first: number | null = null;
  let underWay: number | null = null;
  let last: number | null = null;
  for (const turn of turns) {
    if (at(turn) > to.valueOf()) continue;
    first = first === null ? turn.ordinal : Math.min(first, turn.ordinal);
    last = last === null ? turn.ordinal : Math.max(last, turn.ordinal);
    if (at(turn) <= from.valueOf()) underWay = underWay === null ? turn.ordinal : Math.max(underWay, turn.ordinal);
  }
  if (first === null || last === null) return null;
  return { firstOrdinal: underWay ?? first, lastOrdinal: last };
}

/**
 * A review URL in one form: no query, fragment or trailing slash, and without
 * the tab a browser was on (`/files`, `/commits`, `/checks`, `/diffs`).
 */
export function normalizeReviewUrl(url: string): string {
  const trimmed = url.trim().replace(/[?#].*$/u, "").replace(/\/+$/u, "");
  return trimmed.replace(/\/(?:files|commits|checks|diffs|changes)$/u, "");
}

/** Whether a text is a review URL: a pull request or a merge request. */
export function isReviewUrl(text: string): boolean {
  return /^https?:\/\/[^\s/]+\/\S+\/(?:pull|pulls|merge_requests|pull-requests)\/\d+(?:[/?#]\S*)?$/u.test(text.trim());
}

/** Whether a text is a commit id or a prefix of at least 7 characters. */
export function isCommitPrefix(text: string): boolean {
  return /^[0-9a-f]{7,40}$/iu.test(text.trim());
}
