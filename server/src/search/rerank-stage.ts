import type { SearchCandidate } from "./backends.js";
import { searchRerankOutcomes, searchRerankScored, searchStageDuration } from "../metrics/metrics.registry.js";
import type { Reranker, RerankOutcome } from "./rerank.js";

/** Counts what one rerank call did, so a budget too small for the CPU is visible. */
export function rerankOutcomeLabel(outcome: RerankOutcome, candidates: number): string {
  if (outcome.scored >= candidates) return "full";
  if (outcome.scored > 0) return "partial";
  return outcome.skipped ?? "budget";
}

function recordRerank(outcome: RerankOutcome, candidates: number, seconds: number): void {
  if (candidates === 0) return;
  searchRerankOutcomes.inc({ outcome: rerankOutcomeLabel(outcome, candidates) });
  searchRerankScored.observe(outcome.scored);
  searchStageDuration.observe({ stage: "rerank" }, seconds);
}

/** First-stage results a cross encoder may reorder unless it names its own depth. The budget decides how many it actually scores. */
export const RERANK_DEPTH = 30;
/** The rank constant of reciprocal rank fusion (Cormack, Clarke and Büttcher, SIGIR 2009). */
const RRF_K = 60;

/** How many first-stage results a search should fetch for this reranker. */
export function rerankDepth(reranker: Reranker): number {
  return reranker.depth ?? RERANK_DEPTH;
}

/**
 * Reorders the leading results with a cross encoder, which reads the query
 * and each result's best passage together.
 *
 * The cross encoder's order is fused with the first stage's by reciprocal
 * rank rather than replacing it: on the evaluation in docs/search.md a pure
 * cross-encoder order helped questions and hurt exact keyword queries, whose
 * first-stage rank is already right, with mMiniLM and gte alike. Results the
 * budget left unscored keep their place after the scored ones, and a reranker
 * that scored nothing leaves the list unchanged.
 */
export async function rerankCandidates(reranker: Reranker, query: string, candidates: readonly SearchCandidate[]): Promise<SearchCandidate[]> {
  const head = candidates.slice(0, rerankDepth(reranker));
  const started = performance.now();
  const outcome = await reranker.rerank(query, head.map((candidate) => ({
    id: candidate.session.id,
    text: `${candidate.session.title}\n${candidate.highlight}`,
  })));
  recordRerank(outcome, head.length, (performance.now() - started) / 1000);
  if (outcome.scored === 0) return [...candidates];
  const scored = head.slice(0, outcome.scored);
  const encoderRank = new Map(outcome.order.slice(0, outcome.scored).map((id, index) => [id, index]));
  const fused = scored
    .map((candidate, index) => ({ candidate, index, score: 1 / (RRF_K + index) + 1 / (RRF_K + encoderRank.get(candidate.session.id)!) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ candidate }) => candidate);
  return [...fused, ...candidates.slice(outcome.scored)];
}
