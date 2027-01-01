import type { TenantContext } from "../store/context.js";
import { filesIn } from "./files.js";
import type { JudgmentKey, NewCandidate, PassageSpan, RecallCandidateStore } from "./store.js";
import { repoKey } from "./scope.js";
import { SupersessionPass } from "./supersession.js";
import type { CandidateRecord, Decider } from "./types.js";

export interface CandidatePassOptions {
  /** Spans judged in one decider call. */
  readonly batch: number;
  /**
   * The most spans one run judges. A session larger than this is finished by
   * the next run: the next upload of a growing transcript, or reprocessing.
   */
  readonly mostSpans: number;
}

export const CANDIDATE_PASS_DEFAULTS: CandidatePassOptions = { batch: 32, mostSpans: 2_000 };

/** The part of a saved session the pass reads. */
export interface CandidateSession {
  readonly id: string;
  readonly redactionStatus?: string | undefined;
  readonly workspace: { readonly path: string; readonly branch?: string | undefined; readonly gitRemote?: string | undefined };
}

export interface CandidatePassResult {
  readonly judged: number;
  readonly candidates: number;
  readonly pruned: number;
  readonly superseded: number;
  /** Spans left for a later run because of `mostSpans`. */
  readonly remaining: number;
}

const NOTHING: CandidatePassResult = { judged: 0, candidates: 0, pruned: 0, superseded: 0, remaining: 0 };

/**
 * Judges a saved session's passages and keeps the result as candidates.
 *
 * Idempotent per (span, model revision, question set): a span judged before
 * is not judged again, so a transcript uploaded again as it grows costs only
 * its new tail, and reprocessing a session changes nothing unless its
 * passages or the decider changed. A session with secret-scanner findings
 * gets no candidates, and loses any it had. Sessions without a workspace,
 * web chats among them, get candidates like any other: the archive tier
 * reaches them.
 */
export class CandidatePass {
  private readonly supersession: SupersessionPass;

  constructor(
    private readonly store: RecallCandidateStore,
    private readonly decider: Decider,
    private readonly options: CandidatePassOptions = CANDIDATE_PASS_DEFAULTS,
    supersession?: SupersessionPass,
  ) {
    this.supersession = supersession ?? new SupersessionPass(store, decider);
  }

  get key(): JudgmentKey {
    return { mechanism: this.decider.mechanism, modelRevision: this.decider.revision, promptHash: this.decider.promptHash };
  }

  async run(context: TenantContext, session: CandidateSession): Promise<CandidatePassResult> {
    if (session.redactionStatus !== "clear") {
      return { ...NOTHING, pruned: await this.store.pruneSession(context, session.id, []) };
    }
    const key = this.key;
    const spans = await this.store.sessionSpans(context, session.id);
    const judged = await this.store.judgedHashes(context, session.id, key);
    const todo = unique(spans).filter((span) => !judged.has(span.hash));
    const now = todo.slice(0, this.options.mostSpans);
    const written: CandidateRecord[] = [];
    for (let start = 0; start < now.length; start += this.options.batch) {
      const batch = now.slice(start, start + this.options.batch);
      const judgments = await this.decider.judge(batch.map((span) => ({ key: span.hash, text: span.text })));
      const rows: NewCandidate[] = batch.map((span, index) => ({
        ...key,
        ...judgments[index]!,
        score: clamp(judgments[index]!.score),
        sessionId: session.id,
        passageOrdinal: span.ordinal,
        turnStart: span.turnStart,
        turnEnd: span.turnEnd,
        spanHash: span.hash,
        workspace: session.workspace.path,
        repoKey: repoKey(session.workspace),
        branch: session.workspace.branch ?? null,
        files: judgments[index]!.role === "none" ? [] : filesIn(span.text),
        writtenAt: span.writtenAt,
      }));
      written.push(...await this.store.saveJudgments(context, rows));
    }
    const remaining = todo.length - now.length;
    // Rows of an older revision go only once this one has judged every span,
    // so a model change never leaves a session with fewer candidates midway.
    const pruned = await this.store.pruneSession(context, session.id, spans.map((span) => span.hash), remaining === 0 ? key : undefined);
    const superseded = await this.supersession.run(context, written, key);
    return {
      judged: written.length,
      candidates: written.filter((row) => row.role !== "none").length,
      pruned,
      superseded,
      remaining,
    };
  }
}

/** One span per hash: a passage repeated word for word in a session is judged once. */
function unique(spans: readonly PassageSpan[]): PassageSpan[] {
  const seen = new Set<string>();
  return spans.filter((span) => (seen.has(span.hash) ? false : (seen.add(span.hash), true)));
}

function clamp(score: number): number {
  return Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
}
