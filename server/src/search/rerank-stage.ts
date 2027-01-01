import type { SearchCandidate } from "./backends.js";
import type { Reranker } from "./rerank.js";

/** First-stage results a cross encoder may reorder. The budget decides how many it actually scores. */
export const RERANK_DEPTH = 30;
/** The rank constant of reciprocal rank fusion (Cormack, Clarke and Büttcher, SIGIR 2009). */
const RRF_K = 60;

/**
 * Reorders the leading results with a cross encoder, which reads the query
 * and each result's best passage together.
 *
 * The cross encoder's order is fused with the first stage's by reciprocal
 * rank rather than replacing it: on the evaluation a pure cross-encoder order
 * helped questions and hurt exact keyword queries, whose first-stage rank is
 * already right. Results the budget left unscored keep their place after the
 * scored ones, and a reranker that scored nothing leaves the list unchanged.
 */
export async function rerankCandidates(reranker: Reranker, query: string, candidates: readonly SearchCandidate[]): Promise<SearchCandidate[]> {
  const head = candidates.slice(0, RERANK_DEPTH);
  const outcome = await reranker.rerank(query, head.map((candidate) => ({
    id: candidate.session.id,
    text: `${candidate.session.title}\n${candidate.highlight}`,
  })));
  if (outcome.scored === 0) return [...candidates];
  const scored = head.slice(0, outcome.scored);
  const encoderRank = new Map(outcome.order.slice(0, outcome.scored).map((id, index) => [id, index]));
  const fused = scored
    .map((candidate, index) => ({ candidate, index, score: 1 / (RRF_K + index) + 1 / (RRF_K + encoderRank.get(candidate.session.id)!) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ candidate }) => candidate);
  return [...fused, ...candidates.slice(outcome.scored)];
}
