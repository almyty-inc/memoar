import { Body, Controller, Get, HttpCode, Inject, Injectable, Optional, Post, Query } from "@nestjs/common";
import type { RedactionStatus, TenantContext } from "../archive-store.js";
import { Tenant } from "../auth.js";
import { sessionSummary } from "../sessions.js";
import { ARCHIVE_STORE, SEARCH_BACKEND, SEMANTIC_SEARCH_PROVIDER } from "../tokens.js";
import { augmentWithNotes, type NoteAugment, type NoteSearchStore } from "./note-hits.js";
import { commitCandidates, withCommitHits, type CommitSearchStore } from "./commit-hits.js";
import { evidenceTerms, passages, type Passage } from "./evidence.js";
import { type SearchBackend, type SearchCandidate, type SearchFilters, words } from "./backends.js";
import type { SemanticSearchProvider } from "./embeddings.js";
import { BuildPackDto, SearchQueryDto } from "./search.dto.js";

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
  ) {}

  async evidence(context: TenantContext, candidate: SearchCandidate, query: string, maximum: number): Promise<Passage[]> {
    const { session } = candidate;
    if (this.backend.evidence) return this.backend.evidence(context, session.id, evidenceTerms(query), maximum);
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
    const [lexical, semantic] = await Promise.allSettled([
      this.backend.lexical(context, query, filters, limit),
      this.semantic.search(context, query, filters, limit),
    ]);
    if (lexical.status === "rejected") throw asError(lexical.reason);
    if (semantic.status === "rejected") {
      return { candidates: lexical.value, requestedMode, realizedMode: "lexical", semanticFailure: semanticFailureOf(semantic.reason) };
    }
    const weights = [1, lexical.value.length > 0 ? SEMANTIC_WEIGHT_BESIDE_LEXICAL : 1];
    return { candidates: combine(words(query).length >= 2 ? 5 : 0, [lexical.value, semantic.value], weights).slice(0, limit), requestedMode, realizedMode: "hybrid", semanticFailure: null };
  }

  async response(context: TenantContext, query: string, mode: "hybrid" | "lexical" | "semantic", filters: SearchFilters, limit: number): Promise<Record<string, unknown>> {
    const started = performance.now();
    const result = await this.execute(context, query, mode, filters, limit);
    if (this.notes) result.candidates = withCommitHits(await commitCandidates(this.notes, context, query, limit), result.candidates).slice(0, limit);
    const notes = this.notes ? await augmentWithNotes(this.notes, context, query, filters, limit, result.candidates) : undefined;
    return searchResponseBody(result, started, notes);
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

export interface PackRequest {
  query: string;
  maxTokens: number;
  maxEvidence: number;
  maxSessions: number;
  maxExcerptChars: number;
  freshnessPolicy: "strict" | "mixed";
  staleAfterDays?: number;
}

/**
 * The last ordinal whose text actually survived the excerpt budget.
 *
 * `[turn 0] ...\n[turn 1] ...` cut to eighty characters carries turn 0 and not
 * one character of turn 1, so a citation reading `turns 0-1` points a reader —
 * or an agent calling `get_excerpt` — at text the pack never quoted. Only turns
 * that begin inside the kept prefix are cited.
 */
function citedTurnEnd(turns: readonly { ordinal: number }[], pieces: readonly string[], keptLength: number): number {
  let offset = 0;
  let last = 0;
  for (const [index, piece] of pieces.entries()) {
    if (offset >= keptLength) break;
    last = index;
    offset += piece.length + 1;
  }
  return turns[last]!.ordinal;
}

/**
 * Sessions are `clear | findings | reviewed`; a pack is `clear | findings |
 * mixed`. Two vocabularies, and this is the only place they meet.
 *
 * Testing for `"findings"` alone silently mapped `"reviewed"` — findings that
 * a human has since masked, not the absence of findings — onto `"clear"`, so a
 * pack assembled entirely out of reviewed sessions told its caller there was
 * nothing sensitive in it.
 */
function packRedactionStatus(statuses: ReadonlySet<RedactionStatus>): "clear" | "findings" | "mixed" {
  const sensitive = statuses.has("findings") || statuses.has("reviewed");
  if (!sensitive) return "clear";
  return statuses.has("clear") ? "mixed" : "findings";
}

export interface PackEvidence {
  sessionId: string;
  turnStart: number;
  turnEnd: number;
  ageDays: number;
  excerpt: string;
}

@Injectable()
export class PackService {
  constructor(private readonly search: SearchService, @Optional() private readonly clock: () => Date = () => new Date()) {}

  async build(context: TenantContext, request: PackRequest): Promise<Record<string, unknown>> {
    const result = await this.search.execute(context, request.query, "hybrid", {}, Math.max(request.maxEvidence, request.maxSessions));
    const candidates = result.candidates;
    const now = this.clock().valueOf();
    const staleAfterDays = request.staleAfterDays ?? 90;
    const maximumCharacters = request.maxTokens * 4;
    const prefix = `# Memoar evidence\n\nQuery: ${request.query}\n`;
    let remaining = Math.max(0, maximumCharacters - prefix.length);
    const evidence: PackEvidence[] = [];
    const selectedSessions = new Set<string>();
    let staleCount = 0;
    const redactions = new Set<RedactionStatus>();
    const sections: string[] = [];
    for (const candidate of candidates) {
      if (evidence.length >= request.maxEvidence || selectedSessions.size >= request.maxSessions) break;
      const ageDays = Math.max(0, Math.floor((now - new Date(candidate.session.updatedAt).valueOf()) / 86_400_000));
      const stale = ageDays > staleAfterDays;
      if (stale && request.freshnessPolicy === "strict") continue;
      if (remaining < 1) break;
      const textualTurns = await this.search.evidence(context, candidate, request.query, Math.min(remaining, request.maxExcerptChars));
      if (!textualTurns.length) continue;
      const turnStart = textualTurns[0]!.ordinal;
      const pieces = textualTurns.map((turn) => `[turn ${turn.ordinal}] ${turn.text}`);
      const fullExcerpt = pieces.join("\n");
      const heading = (turnEnd: number): string => `\n## [${evidence.length + 1}] ${candidate.session.id} turns ${turnStart}-${turnEnd} age ${ageDays}d\n`;
      // Budget against the widest heading this section could print. The real
      // one names a turn no later than the last, so it is never longer.
      const widestHeading = heading(textualTurns.at(-1)!.ordinal);
      const availableExcerpt = Math.min(request.maxExcerptChars, Math.max(0, remaining - widestHeading.length - 1));
      if (availableExcerpt < 1) break;
      const excerpt = fullExcerpt.slice(0, availableExcerpt);
      const turnEnd = citedTurnEnd(textualTurns, pieces, excerpt.length);
      const section = `${heading(turnEnd)}${excerpt}\n`;
      if (section.length > remaining) break;
      remaining -= section.length;
      sections.push(section);
      evidence.push({ sessionId: candidate.session.id, turnStart, turnEnd, ageDays, excerpt });
      selectedSessions.add(candidate.session.id);
      if (stale) staleCount += 1;
      redactions.add(candidate.session.redactionStatus);
    }
    const markdown = `${prefix}${sections.join("")}`.slice(0, maximumCharacters);
    const redactionStatus = packRedactionStatus(redactions);
    return {
      query: request.query,
      markdown,
      evidence,
      tokenEstimate: Math.ceil(markdown.length / 4),
      staleCount,
      redactionStatus,
    };
  }
}

@Controller()
export class SearchController {
  constructor(private readonly search: SearchService, private readonly packs: PackService) {}

  @Get("search")
  searchSessions(@Tenant() context: TenantContext, @Query() query: SearchQueryDto): Promise<Record<string, unknown>> {
    return this.search.response(context, query.q ?? "", query.mode ?? "hybrid", {
      ...(query.agent ? { agent: query.agent } : {}),
      ...(query.workspace ? { workspace: query.workspace } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
    }, query.limit ?? 30);
  }

  // Nest defaults POST to 201, but the contract documents 200: a pack is a
  // computed projection over existing sessions, not a created resource.
  @Post("pack")
  @HttpCode(200)
  pack(@Tenant() context: TenantContext, @Body() body: BuildPackDto): Promise<Record<string, unknown>> {
    return this.packs.build(context, body);
  }
}
