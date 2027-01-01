import { Injectable, Optional } from "@nestjs/common";
import type { RedactionStatus, TenantContext } from "../archive-store.js";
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

