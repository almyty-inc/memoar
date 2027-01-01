import type { EmbeddingProvider } from "../../search/embeddings.js";
import { argmax, CHANGING_STATEMENT, OUTCOME_STATEMENTS, promptHash, ROLE_STATEMENTS } from "../questions.js";
import { CANDIDATE_ROLES, OUTCOMES, type Decider, type Span, type SpanJudgment, type SpanPair } from "../types.js";
import { cosine, VectorCache } from "./pair-scorers.js";

export interface EmbeddingThresholdOptions {
  /** The cosine from which a span counts as resting on changing facts. */
  readonly changingAt: number;
  /** The cosine from which a newer span counts as replacing an older one. */
  readonly supersedeAt: number;
}

export const EMBEDDING_THRESHOLD_DEFAULTS: EmbeddingThresholdOptions = { changingAt: 0.6, supersedeAt: 0.92 };

/**
 * The baseline the decision model has to beat: similarity alone.
 *
 * It keeps every span as a candidate, labelling its role and outcome by the
 * nearest statement, and answers relevance with the cosine of cue and span.
 * That is what text that looks like the prompt finds. It is not the
 * production decider.
 */
export class EmbeddingThresholdDecider implements Decider {
  readonly mechanism = "embedding-threshold";
  readonly promptHash: string;
  readonly supersedeAt: number;
  private readonly vectors: VectorCache;

  constructor(embedder: EmbeddingProvider, readonly revision: string, private readonly options = EMBEDDING_THRESHOLD_DEFAULTS) {
    this.vectors = new VectorCache(embedder);
    this.promptHash = promptHash({ mechanism: this.mechanism, ...options });
    this.supersedeAt = options.supersedeAt;
  }

  async judge(spans: readonly Span[]): Promise<SpanJudgment[]> {
    const roles = await Promise.all(CANDIDATE_ROLES.map((role) => this.vectors.get(ROLE_STATEMENTS[role])));
    const outcomes = await Promise.all(OUTCOMES.map((outcome) => this.vectors.get(OUTCOME_STATEMENTS[outcome])));
    const changing = await this.vectors.get(CHANGING_STATEMENT);
    const judgments: SpanJudgment[] = [];
    for (const span of spans) {
      const vector = await this.vectors.get(span.text);
      const roleScores = roles.map((role) => cosine(vector, role));
      const best = argmax(roleScores);
      judgments.push({
        role: CANDIDATE_ROLES[best]!,
        outcome: OUTCOMES[argmax(outcomes.map((outcome) => cosine(vector, outcome)))]!,
        changingFacts: cosine(vector, changing) >= this.options.changingAt,
        score: Math.max(0, roleScores[best]!),
      });
    }
    return judgments;
  }

  async supersedes(pairs: readonly SpanPair[]): Promise<number[]> {
    const scores: number[] = [];
    for (const pair of pairs) scores.push(cosine(await this.vectors.get(pair.older.text), await this.vectors.get(pair.newer.text)));
    return scores;
  }

  async relevance(cue: string, spans: readonly Span[]): Promise<number[]> {
    const target = await this.vectors.get(cue);
    const scores: number[] = [];
    for (const span of spans) scores.push(Math.max(0, cosine(target, await this.vectors.get(span.text))));
    return scores;
  }
}
