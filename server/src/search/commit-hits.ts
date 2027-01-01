import type { ArchiveStore, TenantContext } from "../archive-store.js";
import { isCommitPrefix, isReviewUrl, normalizeReviewUrl } from "../store/commit-links.js";
import type { SearchCandidate } from "./backends.js";

export type CommitSearchStore = Partial<Pick<ArchiveStore, "commitLinks">> & Pick<ArchiveStore, "getSessionHeaders">;

/**
 * The sessions behind a commit id or a review URL typed into search.
 *
 * Text search would only find a commit id that somebody pasted into a
 * conversation. A linked session is what the query means, so those sessions
 * lead the results. Any other query adds nothing and costs no statement.
 */
export async function commitCandidates(
  store: CommitSearchStore,
  context: TenantContext,
  query: string,
  limit: number,
): Promise<SearchCandidate[]> {
  const text = query.trim();
  if (!store.commitLinks) return [];
  const lookup = isCommitPrefix(text) ? { commit: text.toLowerCase() }
    : isReviewUrl(text) ? { pr: normalizeReviewUrl(text) } : null;
  if (!lookup) return [];
  const links = await store.commitLinks.find(context, { ...lookup, limit });
  if (!links.length) return [];
  const ids = [...new Set(links.map((link) => link.sessionId))];
  const headers = new Map((await store.getSessionHeaders(context, ids)).map((header) => [header.id, header]));
  return ids.flatMap((id) => {
    const session = headers.get(id);
    const link = links.find((candidate) => candidate.sessionId === id)!;
    return session ? [{ session, score: 1, highlight: `Produced commit ${link.commitSha.slice(0, 12)}` }] : [];
  });
}

/** Linked sessions first, then the text results without them. */
export function withCommitHits(hits: readonly SearchCandidate[], candidates: readonly SearchCandidate[]): SearchCandidate[] {
  if (!hits.length) return [...candidates];
  const linked = new Set(hits.map((hit) => hit.session.id));
  return [...hits, ...candidates.filter((candidate) => !linked.has(candidate.session.id))];
}
