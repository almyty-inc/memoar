// How a replay turns scores into a pack: the items above the fire threshold,
// best first, each a verbatim excerpt with its citation, under a token budget.
import { tokens } from "../../../src/recall/deciders/rules.js";
import type { PackItem, PromptOutcome } from "./metrics.js";

export const PACK_BUDGET_TOKENS = 350;
export const MOST_ITEMS = 3;
/** Characters of one item's excerpt: a verbatim window of the span, never a rewrite. */
export const EXCERPT_CHARACTERS = 400;
/** The citation line each item carries: session, turns, age, role. */
export const CITATION_TOKENS = 14;

/** A rough token count for budgets: four characters a token. */
export function tokenEstimate(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * The verbatim window of a span that shares most words with the cue: the
 * best line, widened with its neighbours up to the excerpt size. Lexical and
 * cheap, and it only ever cuts the original text.
 */
export function excerpt(cue: string, text: string, size = EXCERPT_CHARACTERS): string {
  if (text.length <= size) return text;
  const lines = text.split("\n");
  const wanted = tokens(cue);
  let best = 0;
  let bestScore = -1;
  lines.forEach((line, index) => {
    let score = 0;
    for (const token of tokens(line)) if (wanted.has(token)) score += 1;
    if (score > bestScore) [best, bestScore] = [index, score];
  });
  let start = best;
  let end = best;
  let length = lines[best]!.length;
  while (length < size && (start > 0 || end < lines.length - 1)) {
    if (end < lines.length - 1) length += lines[++end]!.length + 1;
    if (length < size && start > 0) length += lines[--start]!.length + 1;
  }
  return lines.slice(start, end + 1).join("\n").slice(0, size);
}

export interface RankedItem { key: string; score: number; excerpt: string }

export function packItem(item: RankedItem): PackItem {
  return { key: item.key, score: item.score, tokens: tokenEstimate(item.excerpt) + CITATION_TOKENS };
}

/** Fires when the best item reaches the threshold, then packs best first under the budget. */
export function pack(promptId: string, ranked: readonly PackItem[], threshold: number, latencyMs: number, budget = PACK_BUDGET_TOKENS): PromptOutcome {
  const chosen: PackItem[] = [];
  let used = 0;
  for (const item of ranked) {
    if (item.score < threshold || chosen.length >= MOST_ITEMS) break;
    if (used + item.tokens > budget) continue;
    chosen.push(item);
    used += item.tokens;
  }
  return { promptId, fired: chosen.length > 0, pack: chosen, ranked: [...ranked], latencyMs };
}

/** The threshold at which a decider fires on `share` of the prompts: the matching quantile of top scores. */
export function thresholdForFireRate(tops: readonly number[], share: number): number {
  if (tops.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...tops].sort((a, b) => b - a);
  const count = Math.max(1, Math.round(share * sorted.length));
  return sorted[Math.min(sorted.length - 1, count - 1)]!;
}
