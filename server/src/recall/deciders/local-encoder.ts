import { argmax, CHANGING_STATEMENT, OUTCOME_STATEMENTS, promptHash, ROLE_STATEMENTS, supersedeQuery } from "../questions.js";
import { OUTCOMES, type Decider, type Outcome, type Span, type SpanJudgment, type SpanPair, type SpanRole } from "../types.js";
import type { PairScorer } from "./pair-scorers.js";

export interface LocalEncoderOptions {
  /**
   * Divides the pair scores before the softmax over one question's answers.
   * A cross encoder's sigmoid scores and a bi-encoder's cosines sit on
   * different scales, so each backend brings its own.
   */
  readonly temperature: number;
  /** The least share of the role softmax a span needs to become a candidate. */
  readonly minScore: number;
  /** The pair score from which a span counts as resting on changing facts. */
  readonly changingAt: number;
  /** The pair score from which a newer span counts as replacing an older one. */
  readonly supersedeAt: number;
}

export const CROSS_ENCODER_DEFAULTS: LocalEncoderOptions = { temperature: 0.1, minScore: 0.35, changingAt: 0.5, supersedeAt: 0.7 };
export const BI_ENCODER_DEFAULTS: LocalEncoderOptions = { temperature: 0.02, minScore: 0.35, changingAt: 0.62, supersedeAt: 0.9 };

const ROLES = Object.keys(ROLE_STATEMENTS) as SpanRole[];

export function softmax(values: readonly number[], temperature: number): number[] {
  const scaled = values.map((value) => value / temperature);
  const top = Math.max(...scaled);
  const weights = scaled.map((value) => Math.exp(value - top));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
}

/**
 * Answers the typed questions with a local encoder: every answer is a pair
 * score of (statement, span), and a question's answer is the statement that
 * scores highest. Nothing is generated and nothing leaves the process.
 *
 * The model comes from an operator-provided directory. No model ships with
 * the server and nothing is downloaded.
 */
export class LocalEncoderDecider implements Decider {
  readonly mechanism = "local-encoder";
  readonly promptHash: string;
  readonly supersedeAt: number;

  constructor(private readonly pairs: PairScorer, private readonly options: LocalEncoderOptions) {
    this.promptHash = promptHash({ mechanism: this.mechanism, ...options });
    this.supersedeAt = options.supersedeAt;
  }

  get revision(): string {
    return this.pairs.revision;
  }

  async judge(spans: readonly Span[]): Promise<SpanJudgment[]> {
    if (spans.length === 0) return [];
    const texts = spans.map((span) => span.text);
    const byRole = await Promise.all(ROLES.map((role) => this.pairs.score(ROLE_STATEMENTS[role], texts)));
    const roles = spans.map((_, index) => {
      const shares = softmax(byRole.map((scores) => scores[index]!), this.options.temperature);
      const best = argmax(shares);
      const role = ROLES[best]!;
      const kept: SpanRole = role !== "none" && shares[best]! >= this.options.minScore ? role : "none";
      return { role: kept, score: shares[best]! };
    });
    // Outcome and change are asked only of spans that are candidates: the
    // rest are kept as `none`, and asking them would double the cost.
    const kept = roles.flatMap((judged, index) => (judged.role === "none" ? [] : [index]));
    const keptTexts = kept.map((index) => texts[index]!);
    const byOutcome = await Promise.all(OUTCOMES.map((outcome) => this.pairs.score(OUTCOME_STATEMENTS[outcome], keptTexts)));
    const changing = await this.pairs.score(CHANGING_STATEMENT, keptTexts);
    const outcomes = new Map<number, { outcome: Outcome; changingFacts: boolean }>();
    kept.forEach((spanIndex, row) => {
      const shares = softmax(byOutcome.map((scores) => scores[row]!), this.options.temperature);
      outcomes.set(spanIndex, { outcome: OUTCOMES[argmax(shares)]!, changingFacts: changing[row]! >= this.options.changingAt });
    });
    const unasked: { outcome: Outcome; changingFacts: boolean } = { outcome: "open", changingFacts: false };
    return roles.map((judged, index) => ({ ...judged, ...(outcomes.get(index) ?? unasked) }));
  }

  async supersedes(pairs: readonly SpanPair[]): Promise<number[]> {
    const scores: number[] = [];
    for (const pair of pairs) scores.push((await this.pairs.score(supersedeQuery(pair.newer.text), [pair.older.text]))[0]!);
    return scores;
  }

  relevance(cue: string, spans: readonly Span[]): Promise<number[]> {
    return this.pairs.score(cue, spans.map((span) => span.text));
  }
}
