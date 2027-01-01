import type { AnnotationStore, SessionHeader, SessionStore, TenantContext } from "../archive-store.js";
import { excerptAround, words, type SearchCandidate, type SearchFilters } from "./backends.js";
import { workspaceMatches } from "../store/context.js";

/** What a search row says when a note on the session matched, with the turns the note cites. */
export interface NoteHit {
  annotationId: string;
  kind: "note" | "summary";
  excerpt: string;
  turnStart?: number;
  turnEnd?: number;
}

/** What notes add to a search: which rows a note matched, rows only a note found, and every row's note count. */
export interface NoteAugment {
  hits: ReadonlyMap<string, NoteHit>;
  extra: SearchCandidate[];
  counts: ReadonlyMap<string, number>;
}

export type NoteSearchStore = Pick<AnnotationStore, "searchNotes" | "noteCounts"> & Pick<SessionStore, "getSessionHeaders">;

function withinFilters(session: SessionHeader, filters: SearchFilters): boolean {
  if (filters.agent && session.source.tool !== filters.agent) return false;
  if (filters.workspace && !workspaceMatches(session.workspace.path, [filters.workspace])) return false;
  if (filters.from && new Date(session.updatedAt) < filters.from) return false;
  return !(filters.to && new Date(session.updatedAt) > filters.to);
}

/**
 * Notes are searched next to transcripts.
 *
 * A note is often the only place a session is described in the words a person
 * would search for later, and the transcript search never read annotations.
 * Every row a note matched says so with `noteHit`. A session that only a note
 * matched is added after the transcript hits, so writing a note about a
 * session is enough to find it again.
 *
 * Three statements whatever the page size: the note search, the headers of the
 * sessions only a note found, and the grouped note count.
 */
export async function augmentWithNotes(
  store: NoteSearchStore,
  context: TenantContext,
  query: string,
  filters: SearchFilters,
  limit: number,
  candidates: readonly SearchCandidate[],
): Promise<NoteAugment> {
  const terms = words(query);
  const matches = await store.searchNotes(context, query, limit * 2);
  const hits = new Map<string, NoteHit>();
  for (const match of matches) {
    if (hits.has(match.sessionId)) continue;
    hits.set(match.sessionId, {
      annotationId: match.annotationId,
      kind: match.kind,
      excerpt: excerptAround(match.text, terms),
      ...(match.turnStart !== undefined && match.turnEnd !== undefined ? { turnStart: match.turnStart, turnEnd: match.turnEnd } : {}),
    });
  }
  const found = new Set(candidates.map((candidate) => candidate.session.id));
  const missing = [...hits.keys()].filter((id) => !found.has(id)).slice(0, limit);
  const headers = missing.length ? await store.getSessionHeaders(context, missing) : [];
  const extra = headers.filter((header) => withinFilters(header, filters))
    .map((session) => ({ session, score: 0, highlight: hits.get(session.id)?.excerpt ?? "" }));
  const counts = await store.noteCounts(context, [...candidates, ...extra].map((candidate) => candidate.session.id));
  return { hits, extra, counts };
}
