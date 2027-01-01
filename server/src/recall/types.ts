/**
 * Recall candidates: spans of past sessions that a local decision model judged
 * worth surfacing again, with a role, an outcome and a citation.
 *
 * A candidate is an annotation. It points at the verbatim span it was judged
 * on (session, turn range, passage) and never carries a rewrite of it. The
 * captured turns are never changed: judging, superseding and pruning touch
 * only the candidate rows.
 *
 * Every number here is a score. None of them is a probability until a
 * calibrator fitted on feedback says so, and nothing calls them "confidence".
 */

export const CANDIDATE_ROLES = ["fact", "decision", "constraint", "preference"] as const;
export type CandidateRole = (typeof CANDIDATE_ROLES)[number];
/** What a span was judged to be. `none` is kept so a span is judged once. */
export type SpanRole = CandidateRole | "none";

export const OUTCOMES = ["worked", "failed", "abandoned", "open"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** A verbatim span of a session as the decider sees it. */
export interface Span {
  /** Stable for the same text in the same place: the passage content hash. */
  readonly key: string;
  readonly text: string;
}

export interface SpanJudgment {
  readonly role: SpanRole;
  readonly outcome: Outcome;
  /** Whether the span rests on facts that change: versions, status, counts. */
  readonly changingFacts: boolean;
  /** How strongly the span scored for its role, in [0, 1]. Not calibrated. */
  readonly score: number;
}

export interface SpanPair {
  readonly older: Span;
  readonly newer: Span;
}

/**
 * A local, non-generative decision model behind typed questions.
 *
 * `mechanism` names how it decides (local-encoder, embedding-threshold,
 * rules), `revision` pins the model files, and `promptHash` pins the
 * questions and thresholds. The three together key a judgment, so changing
 * any of them judges every span again and leaves the old rows to pruning.
 */
export interface Decider {
  readonly mechanism: string;
  readonly revision: string;
  readonly promptHash: string;
  /** One judgment per span, in input order. */
  judge(spans: readonly Span[]): Promise<SpanJudgment[]>;
  /** For each pair, a score that the newer span replaces or contradicts the older. */
  supersedes(pairs: readonly SpanPair[]): Promise<number[]>;
  /** For each span, a score that it bears on the cue. Used by replay and by selection. */
  relevance(cue: string, spans: readonly Span[]): Promise<number[]>;
  /** The score from which a pair counts as superseded. */
  readonly supersedeAt: number;
}

/** A judged span, as the candidate store keeps it. */
export interface CandidateRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly passageOrdinal: number;
  readonly turnStart: number;
  readonly turnEnd: number;
  readonly spanHash: string;
  readonly role: SpanRole;
  readonly outcome: Outcome;
  readonly changingFacts: boolean;
  readonly score: number;
  readonly mechanism: string;
  readonly modelRevision: string;
  readonly promptHash: string;
  readonly workspace: string;
  /** What the related tier compares: a normalized git remote or a repository root. Null without a workspace. */
  readonly repoKey: string | null;
  readonly branch: string | null;
  readonly files: readonly string[];
  readonly writtenAt: string;
  readonly stale: boolean;
  readonly staleBy: string | null;
  /** When the row was written, which is when the annotation was created. */
  readonly createdAt: string;
}
