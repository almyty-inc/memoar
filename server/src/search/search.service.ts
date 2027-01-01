import { Inject, Injectable, Optional } from "@nestjs/common";
import type { ArchivedSession, TenantContext } from "../archive-store.js";
import { searchStageDuration } from "../metrics/metrics.registry.js";
import { sessionSummary } from "../sessions.js";
import type { NoteMatch } from "../store/interfaces.js";
import { ARCHIVE_STORE, RERANKER, SEARCH_BACKEND, SEMANTIC_SEARCH_PROVIDER } from "../tokens.js";
import { RERANK_DEPTH, rerankCandidates } from "./rerank-stage.js";
import type { Reranker } from "./rerank.js";
import { augmentWithNotes, type NoteAugment, type NoteSearchStore } from "./note-hits.js";
import { commitCandidates, withCommitHits, type CommitSearchStore } from "./commit-hits.js";
import { evidenceTerms, passages, type Passage } from "./evidence.js";
import { type SearchBackend, type SearchCandidate, type SearchFilters, words } from "./backends.js";
import type { SemanticSearchProvider } from "./embeddings.js";

/**
 * Reciprocal rank fusion over any number of ranked lists.
 *
 * It used to take exactly two, lexical and semantic, which is all a
 * single-tenant search has. A team search has one pair *per member tenant*, and
 * their raw scores are not comparable across tenants — a ts_rank from one
 * archive means nothing against a ts_rank from another. RRF only reads
 * positions, so feeding it the lists separately fuses them without ever
 * pretending the scores line up. Two lists in, behaviour is unchanged.
 */
export function fuse(...lists: readonly (readonly SearchCandidate[])[]): SearchCandidate[] {
  return combine(0, lists);
}

/**
 * How much a semantic position counts against a lexical one when the lexical
 * leg found something. Vectors find what words miss, and they also find
 * something for every query, so a session only the semantic leg found ranks
 * below the lexical hits at the same position and a session both found ranks
 * above either.
 */
const SEMANTIC_WEIGHT_BESIDE_LEXICAL = 0.5;

function combine(protectedHits: number, lists: readonly (readonly SearchCandidate[])[], weights: readonly number[] = []): SearchCandidate[] {
  const fused = new Map<string, SearchCandidate & { fused: number }>();
  for (const [position, list] of lists.entries()) {
    const weight = weights[position] ?? 1;
    for (const [index, candidate] of list.entries()) {
      // Preserve precise multi-word matches before expanding to related topics.
      // A bonus above both legs combined also preserves their lexical order.
      const bonus = list === lists[0] && index < protectedHits ? (protectedHits - index) / 30 : 0;
      const current = fused.get(candidate.session.id);
      if (current) current.fused += weight / (60 + index + 1);
      else fused.set(candidate.session.id, { ...candidate, fused: bonus + weight / (60 + index + 1) });
    }
  }
  return [...fused.values()].sort((left, right) => right.fused - left.fused || left.session.id.localeCompare(right.session.id))
    .map(({ fused: score, ...candidate }) => ({ ...candidate, score }));
}

/** Records how long a hybrid leg took, whether it succeeded or not. */
async function timedStage<T>(stage: "lexical" | "semantic", work: Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await work;
  } finally {
    searchStageDuration.observe({ stage }, (performance.now() - started) / 1000);
  }
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

function semanticFailureOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : "semantic_provider_failed";
}

export interface SearchResult {
  candidates: SearchCandidate[];
  requestedMode: "hybrid" | "lexical" | "semantic";
  realizedMode: "hybrid" | "lexical" | "semantic";
  semanticFailure: string | null;
}

@Injectable()
export class SearchService {
  constructor(
    @Inject(SEARCH_BACKEND) private readonly backend: SearchBackend,
    @Inject(SEMANTIC_SEARCH_PROVIDER) private readonly semantic: SemanticSearchProvider,
    /** Where notes are searched. Absent, a search reads transcripts only. */
    @Optional() @Inject(ARCHIVE_STORE) private readonly notes: (NoteSearchStore & CommitSearchStore) | null = null,
    /** Reorders the leading hybrid results when configured. Absent, the fused order stands. */
    @Optional() @Inject(RERANKER) private readonly reranker: Reranker | null = null,
  ) {}

  async evidence(context: TenantContext, candidate: SearchCandidate, query: string, maximum: number): Promise<Passage[]> {
    const { session } = candidate;
    // Quote the passage search ranked the session by, so a pack cites the
    // same turns its search result showed.
    const near = candidate.turnStart !== undefined && candidate.turnEnd !== undefined ? { turnStart: candidate.turnStart, turnEnd: candidate.turnEnd } : undefined;
    if (this.backend.evidence) return this.backend.evidence(context, session.id, evidenceTerms(query), maximum, near);
    const full = "turns" in session ? session : (await this.backend.sessions(context, [session.id]))[0];
    return full ? passages(full, query, maximum) : [];
  }

  async execute(
    context: TenantContext,
    query: string,
    requestedMode: "hybrid" | "lexical" | "semantic" = "hybrid",
    filters: SearchFilters = {},
    limit = 30,
  ): Promise<SearchResult> {
    if (requestedMode === "lexical") {
      return { candidates: await this.backend.lexical(context, query, filters, limit), requestedMode, realizedMode: "lexical", semanticFailure: null };
    }
    // A semantic search runs the semantic leg and nothing else. Starting the
    // lexical query up front bought a round trip that the success path then
    // threw away, and left its promise unread: a rejection with no handler
    // attached is, on Node's defaults, a process exit rather than a 500.
    if (requestedMode === "semantic") {
      try {
        return { candidates: await this.semantic.search(context, query, filters, limit), requestedMode, realizedMode: "semantic", semanticFailure: null };
      } catch (error) {
        return { candidates: await this.backend.lexical(context, query, filters, limit), requestedMode, realizedMode: "lexical", semanticFailure: semanticFailureOf(error) };
      }
    }
    // Hybrid runs both legs together, and settles both before reading either.
    // Awaiting the semantic leg first left the same window open: a lexical
    // failure landing while an embedding call was still in flight was an
    // unhandled rejection, not a failed request.
    // With a reranker, both legs supply its depth, and the page is cut after it.
    const depth = this.reranker ? Math.max(limit, RERANK_DEPTH) : limit;
    const [lexical, semantic] = await Promise.allSettled([
      timedStage("lexical", this.backend.lexical(context, query, filters, depth)),
      timedStage("semantic", this.semantic.search(context, query, filters, depth)),
    ]);
    if (lexical.status === "rejected") throw asError(lexical.reason);
    if (semantic.status === "rejected") {
      return { candidates: await this.reranked(query, lexical.value, limit), requestedMode, realizedMode: "lexical", semanticFailure: semanticFailureOf(semantic.reason) };
    }
    const weights = [1, lexical.value.length > 0 ? SEMANTIC_WEIGHT_BESIDE_LEXICAL : 1];
    const fused = combine(words(query).length >= 2 ? 5 : 0, [lexical.value, semantic.value], weights);
    return { candidates: await this.reranked(query, fused, limit), requestedMode, realizedMode: "hybrid", semanticFailure: null };
  }

  private async reranked(query: string, candidates: SearchCandidate[], limit: number): Promise<SearchCandidate[]> {
    const ordered = this.reranker ? await rerankCandidates(this.reranker, query, candidates) : candidates;
    return ordered.slice(0, limit);
  }

  async response(context: TenantContext, query: string, mode: "hybrid" | "lexical" | "semantic", filters: SearchFilters, limit: number): Promise<Record<string, unknown>> {
    const started = performance.now();
    const result = await this.execute(context, query, mode, filters, limit);
    if (this.notes) result.candidates = withCommitHits(await commitCandidates(this.notes, context, query, limit), result.candidates).slice(0, limit);
    const notes = this.notes ? await augmentWithNotes(this.notes, context, query, filters, limit, result.candidates) : undefined;
    return searchResponseBody(result, started, notes);
  }

  /** Notes and summaries whose text matches, each with the turns it cites. Empty when notes are not searched. */
  learnings(context: TenantContext, query: string, limit: number): Promise<NoteMatch[]> {
    return this.notes ? this.notes.searchNotes(context, query, limit) : Promise.resolve([]);
  }

  /** Whole sessions, turns included, for a caller that quotes them. */
  sessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]> {
    return this.backend.sessions(context, sessionIds);
  }
}

/**
 * One response shape for every search route. The team fan-out returns the same
 * body as `/search` — same items, same aggregations, same meta — so a client
 * renders one result list and not two, and so a field added here cannot appear
 * on one route and be forgotten on the other.
 */
export function searchResponseBody(result: SearchResult, startedAt: number, notes?: NoteAugment): Record<string, unknown> {
  const agents: Record<string, number> = {};
  const workspaces: Record<string, number> = {};
  const candidates = notes ? [...result.candidates, ...notes.extra] : result.candidates;
  for (const candidate of candidates) {
    agents[candidate.session.source.tool] = (agents[candidate.session.source.tool] ?? 0) + 1;
    workspaces[candidate.session.workspace.path] = (workspaces[candidate.session.workspace.path] ?? 0) + 1;
  }
  return {
    items: candidates.map((candidate) => {
      const noteHit = notes?.hits.get(candidate.session.id);
      return {
        ...sessionSummary(candidate.session),
        score: candidate.score,
        highlight: candidate.highlight,
        ...(notes ? { noteCount: notes.counts.get(candidate.session.id) ?? 0 } : {}),
        ...(noteHit ? { noteHit } : {}),
      };
    }),
    nextCursor: null,
    aggregations: { agents, workspaces },
    meta: {
      requestedMode: result.requestedMode,
      realizedMode: result.realizedMode,
      tookMs: Math.max(0, Math.round(performance.now() - startedAt)),
      semanticFailure: result.semanticFailure,
    },
  };
}
