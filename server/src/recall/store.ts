import type { TenantContext } from "../store/context.js";
import type { ScopeTier } from "./scope.js";
import type { CandidateRecord, Outcome, SpanRole } from "./types.js";

/** A passage of a stored session, as the candidate pass reads it. */
export interface PassageSpan {
  readonly ordinal: number;
  readonly turnStart: number;
  readonly turnEnd: number;
  readonly text: string;
  readonly hash: string;
  /** When the span's last turn was captured. */
  readonly writtenAt: string;
}

/** Which decider wrote a row: rows of another revision or question set are not compared. */
export interface JudgmentKey {
  readonly mechanism: string;
  readonly modelRevision: string;
  readonly promptHash: string;
}

export interface NewCandidate extends JudgmentKey {
  readonly sessionId: string;
  readonly passageOrdinal: number;
  readonly turnStart: number;
  readonly turnEnd: number;
  readonly spanHash: string;
  readonly role: SpanRole;
  readonly outcome: Outcome;
  readonly changingFacts: boolean;
  readonly score: number;
  readonly workspace: string;
  readonly repoKey: string | null;
  readonly branch: string | null;
  readonly files: readonly string[];
  readonly writtenAt: string;
}

/** A candidate with the verbatim text of the passage it cites. */
export interface CandidateWithText extends CandidateRecord {
  readonly text: string;
}

/**
 * Which candidates a query reaches. `workspace`: that workspace path.
 * `related`: that repository key, in any workspace. `archive`: every
 * candidate of the tenant, sessions without a workspace included.
 */
export interface CandidateScope {
  readonly tier: ScopeTier;
  readonly workspace: string;
  readonly repoKey: string | null;
}

export interface CandidateQuery extends JudgmentKey {
  readonly scope: CandidateScope;
  /** Only candidates written at or before this instant. */
  readonly before: string;
  /** Only candidates written at or after this instant. */
  readonly after: string;
  readonly limit: number;
  readonly includeStale: boolean;
  /** Only candidates after this one in the newest-first order: the page cursor. */
  readonly cursor?: { readonly writtenAt: string; readonly id: string } | undefined;
}

export interface RecallCandidateStore {
  /** The session's passages that quote turns, oldest first. The title passage is left out. */
  sessionSpans(context: TenantContext, sessionId: string): Promise<PassageSpan[]>;
  /** Span hashes of the session this decider has already judged. */
  judgedHashes(context: TenantContext, sessionId: string, key: JudgmentKey): Promise<Set<string>>;
  /** Writes judgments, skipping any already written. Returns the rows this call wrote. */
  saveJudgments(context: TenantContext, rows: readonly NewCandidate[]): Promise<CandidateRecord[]>;
  /**
   * Deletes the session's rows whose passage no longer exists and, when
   * `keep` is given, the rows another model revision or question set wrote.
   * Returns how many.
   */
  pruneSession(context: TenantContext, sessionId: string, liveHashes: readonly string[], keep?: JudgmentKey): Promise<number>;
  /** Candidates (not `none`) of one workspace and decider, newest first, with their text. */
  candidates(context: TenantContext, query: CandidateQuery): Promise<CandidateWithText[]>;
  /** The key of the decider that wrote most recently: the one the API serves. Null before any judgment. */
  latestKey(context: TenantContext): Promise<JudgmentKey | null>;
  /** The repository key candidates of this workspace carry, or null when none does. */
  repoKeyFor(context: TenantContext, workspace: string): Promise<string | null>;
  /** Marks candidates stale, naming the candidate that replaced each. */
  markStale(context: TenantContext, marks: readonly { id: string; staleBy: string }[]): Promise<void>;
}
