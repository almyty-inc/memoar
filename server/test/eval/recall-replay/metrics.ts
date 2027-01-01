// The replay's numbers, as pure functions over labelled results, so they are
// tested on synthetic data and never need the archive to be checked.

export interface PackItem { key: string; score: number; tokens: number }

/** What one decider did for one prompt. */
export interface PromptOutcome {
  promptId: string;
  fired: boolean;
  /** The packed items, best first. Empty when it abstained. */
  pack: PackItem[];
  /** Every scored item, best first, packed or not. */
  ranked: PackItem[];
  latencyMs: number;
}

/** Labels keyed by `${promptId}|${itemKey}`: true when the item would have helped. */
export type Labels = ReadonlyMap<string, boolean>;

export const labelKey = (promptId: string, itemKey: string): string => `${promptId}|${itemKey}`;

export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1));
  return sorted[rank]!;
}

/** A pack is useful when at least one packed item is labelled helpful. */
export function packUseful(outcome: PromptOutcome, labels: Labels): boolean {
  return outcome.pack.some((item) => labels.get(labelKey(outcome.promptId, item.key)) === true);
}

/** Prompts where some labelled item would have helped, from either decider: the pooled relevant set. */
export function relevantPrompts(labels: Labels): Set<string> {
  const prompts = new Set<string>();
  for (const [key, helpful] of labels) if (helpful) prompts.add(key.slice(0, key.indexOf("|")));
  return prompts;
}

export interface Summary {
  prompts: number;
  fires: number;
  usefulFires: number;
  /** Useful fires over fires. */
  precision: number;
  /** Useful fires over prompts where a helpful item existed in the labelled pool. */
  recall: number;
  /** Prompts with a helpful item in the pool where this decider's pack had none. */
  missed: number;
  tokensPerFire: number;
  p50Ms: number;
  p95Ms: number;
  /** Of the useful packs, the share still useful without their top item. */
  survivesTopRemoval: number;
  /** Item level: expected calibration error of the scores against labels, 10 bins. */
  ece: number;
  /** Item level: mean squared error of the scores against labels. */
  brier: number;
  labelledItems: number;
}

export function summarize(outcomes: readonly PromptOutcome[], labels: Labels): Summary {
  const relevant = relevantPrompts(labels);
  const fired = outcomes.filter((outcome) => outcome.fired);
  const useful = fired.filter((outcome) => packUseful(outcome, labels));
  const withoutTop = useful.filter((outcome) => packUseful({ ...outcome, pack: outcome.pack.slice(1) }, labels));
  const scored = outcomes.flatMap((outcome) => outcome.ranked.flatMap((item) => {
    const label = labels.get(labelKey(outcome.promptId, item.key));
    return label === undefined ? [] : [{ score: item.score, label }];
  }));
  return {
    prompts: outcomes.length,
    fires: fired.length,
    usefulFires: useful.length,
    precision: ratio(useful.length, fired.length),
    recall: ratio(useful.filter((outcome) => relevant.has(outcome.promptId)).length, relevant.size),
    missed: outcomes.filter((outcome) => relevant.has(outcome.promptId) && !packUseful(outcome, labels)).length,
    tokensPerFire: ratio(fired.reduce((sum, outcome) => sum + outcome.pack.reduce((total, item) => total + item.tokens, 0), 0), fired.length),
    p50Ms: percentile(outcomes.map((outcome) => outcome.latencyMs), 0.5),
    p95Ms: percentile(outcomes.map((outcome) => outcome.latencyMs), 0.95),
    survivesTopRemoval: ratio(withoutTop.length, useful.length),
    ece: expectedCalibrationError(scored),
    brier: brierScore(scored),
    labelledItems: scored.length,
  };
}

export function ratio(part: number, whole: number): number {
  return whole === 0 ? Number.NaN : part / whole;
}

export function brierScore(pairs: readonly { score: number; label: boolean }[]): number {
  if (pairs.length === 0) return Number.NaN;
  return pairs.reduce((sum, pair) => sum + (clamp01(pair.score) - (pair.label ? 1 : 0)) ** 2, 0) / pairs.length;
}

export function expectedCalibrationError(pairs: readonly { score: number; label: boolean }[], bins = 10): number {
  if (pairs.length === 0) return Number.NaN;
  const totals = Array.from({ length: bins }, () => ({ count: 0, score: 0, positive: 0 }));
  for (const pair of pairs) {
    const score = clamp01(pair.score);
    const bin = totals[Math.min(bins - 1, Math.floor(score * bins))]!;
    bin.count += 1;
    bin.score += score;
    bin.positive += pair.label ? 1 : 0;
  }
  return totals.reduce((sum, bin) => (bin.count === 0 ? sum : sum + (bin.count / pairs.length) * Math.abs(bin.score / bin.count - bin.positive / bin.count)), 0);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export interface CacheImpact {
  /** Prefix invalidations caused by injection. Zero by construction: only the current turn changes. */
  prefixInvalidations: number;
  /** Tokens added as fresh input on the turns that fired. */
  addedInputTokens: number;
  /** The same tokens written to the prompt cache when the next turn extends the prefix. */
  addedCacheWriteTokens: number;
  /** Added tokens per prompt, over all prompts. */
  addedTokensPerPrompt: number;
}

/**
 * What injection costs the prompt cache. The pack goes only into the current
 * user turn, so the cached prefix (system prompt and earlier turns) is never
 * changed: the cost is the pack's own tokens, read once as fresh input and
 * then cached as part of the history.
 */
export function cacheImpact(outcomes: readonly PromptOutcome[]): CacheImpact {
  const added = outcomes.reduce((sum, outcome) => sum + outcome.pack.reduce((total, item) => total + item.tokens, 0), 0);
  return { prefixInvalidations: 0, addedInputTokens: added, addedCacheWriteTokens: added, addedTokensPerPrompt: ratio(added, outcomes.length) };
}
