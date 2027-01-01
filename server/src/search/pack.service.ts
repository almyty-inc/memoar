import { Injectable, Optional } from "@nestjs/common";
import type { RedactionStatus, TenantContext } from "../archive-store.js";
import type { NoteMatch } from "../store/interfaces.js";
import type { Passage } from "./evidence.js";
import { SearchService } from "./search.service.js";

export interface PackRequest {
  query: string;
  maxTokens: number;
  maxEvidence: number;
  maxSessions: number;
  maxExcerptChars: number;
  freshnessPolicy: "strict" | "mixed";
  staleAfterDays?: number;
}

export interface PackEvidence {
  sessionId: string;
  turnStart: number;
  turnEnd: number;
  ageDays: number;
  excerpt: string;
  /** Set when a note or summary matched and its source span is what is quoted. */
  noteId?: string;
  noteKind?: "note" | "summary";
}

/** How long a learning's own words may run in a pack heading before they are cut. */
const LEARNING_LINE_CHARS = 300;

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

/** One session's contribution to a pack, before the budget is applied. */
interface Source {
  sessionId: string;
  updatedAt: string;
  redactionStatus: RedactionStatus;
  turns: Passage[];
  learning?: NoteMatch;
}

/**
 * Cited evidence under a token budget.
 *
 * Every excerpt is the archived turns themselves. A note or summary that
 * matches the query is a pointer to its source span: the pack quotes those
 * turns and prints the learning beside them, never in their place. Learnings
 * come first because a person or an agent already judged those turns worth
 * keeping. Transcript hits follow, skipping a session a learning already
 * quoted.
 */
@Injectable()
export class PackService {
  constructor(private readonly search: SearchService, @Optional() private readonly clock: () => Date = () => new Date()) {}

  async build(context: TenantContext, request: PackRequest): Promise<Record<string, unknown>> {
    const result = await this.search.execute(context, request.query, "hybrid", {}, Math.max(request.maxEvidence, request.maxSessions));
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
    const full = () => evidence.length >= request.maxEvidence || selectedSessions.size >= request.maxSessions || remaining < 1;

    /** Adds one section. False when the budget cannot hold even its heading. */
    const add = (source: Source): boolean => {
      const ageDays = Math.max(0, Math.floor((now - new Date(source.updatedAt).valueOf()) / 86_400_000));
      const stale = ageDays > staleAfterDays;
      if (stale && request.freshnessPolicy === "strict") return true;
      const turnStart = source.turns[0]!.ordinal;
      const pieces = source.turns.map((turn) => `[turn ${turn.ordinal}] ${turn.text}`);
      const fullExcerpt = pieces.join("\n");
      const heading = (turnEnd: number): string => `\n## [${evidence.length + 1}] ${source.sessionId} turns ${turnStart}-${turnEnd} age ${ageDays}d\n${learningLine(source.learning)}`;
      // Budget against the widest heading this section could print. The real
      // one names a turn no later than the last, so it is never longer.
      const widestHeading = heading(source.turns.at(-1)!.ordinal);
      const availableExcerpt = Math.min(request.maxExcerptChars, Math.max(0, remaining - widestHeading.length - 1));
      if (availableExcerpt < 1) return false;
      const excerpt = fullExcerpt.slice(0, availableExcerpt);
      const turnEnd = citedTurnEnd(source.turns, pieces, excerpt.length);
      const section = `${heading(turnEnd)}${excerpt}\n`;
      if (section.length > remaining) return false;
      remaining -= section.length;
      sections.push(section);
      evidence.push({
        sessionId: source.sessionId, turnStart, turnEnd, ageDays, excerpt,
        ...(source.learning ? { noteId: source.learning.annotationId, noteKind: source.learning.kind } : {}),
      });
      selectedSessions.add(source.sessionId);
      if (stale) staleCount += 1;
      redactions.add(source.redactionStatus);
      return true;
    };

    for (const source of await this.learningSources(context, request)) {
      if (full() || !add(source)) break;
    }
    for (const candidate of result.candidates) {
      if (full()) break;
      if (selectedSessions.has(candidate.session.id)) continue;
      const turns = await this.search.evidence(context, candidate, request.query, Math.min(remaining, request.maxExcerptChars));
      if (!turns.length) continue;
      const { id, updatedAt, redactionStatus } = candidate.session;
      if (!add({ sessionId: id, updatedAt, redactionStatus, turns })) break;
    }
    const markdown = `${prefix}${sections.join("")}`.slice(0, maximumCharacters);
    return {
      query: request.query,
      markdown,
      evidence,
      tokenEstimate: Math.ceil(markdown.length / 4),
      staleCount,
      redactionStatus: packRedactionStatus(redactions),
    };
  }

  /** The matching learnings that cite a span, each with the stored text of the turns in it. */
  private async learningSources(context: TenantContext, request: PackRequest): Promise<Source[]> {
    const matches = (await this.search.learnings(context, request.query, request.maxEvidence))
      .filter((match) => match.turnStart !== undefined && match.turnEnd !== undefined);
    if (matches.length === 0) return [];
    const sessions = new Map((await this.search.sessions(context, [...new Set(matches.map((match) => match.sessionId))]))
      .map((session) => [session.id, session]));
    const sources: Source[] = [];
    for (const match of matches) {
      const session = sessions.get(match.sessionId);
      if (!session) continue;
      const turns = session.turns
        .filter((turn) => turn.ordinal >= match.turnStart! && turn.ordinal <= match.turnEnd!)
        .map((turn) => ({ ordinal: turn.ordinal, text: turn.blocks.map((block) => block.text ?? "").join("\n") }))
        .filter((turn) => turn.text.trim() !== "");
      if (turns.length === 0) continue;
      sources.push({ sessionId: session.id, updatedAt: session.updatedAt, redactionStatus: session.redactionStatus, turns, learning: match });
    }
    return sources;
  }
}

/** The line a learning adds above the turns it cites: which note it is and what it says. */
function learningLine(learning: NoteMatch | undefined): string {
  if (!learning) return "";
  const text = learning.text.replace(/\s+/gu, " ").trim();
  const shown = text.length > LEARNING_LINE_CHARS ? `${text.slice(0, LEARNING_LINE_CHARS)}...` : text;
  return `${learning.kind === "summary" ? "Summary" : "Note"} ${learning.annotationId}: ${shown}\n`;
}
