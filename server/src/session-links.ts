import type { SessionHeader } from "./archive-store.js";
import type { SessionLineage } from "./store/lineage.js";

/** What a summary says about the sessions around it. Every field is absent when it does not apply. */
export interface SessionLinks {
  parentSessionId?: string;
  continuesSessionId?: string;
  continuedBySessionId?: string;
  subagentCount?: number;
  compactionCount?: number;
}

/**
 * The links of one session.
 *
 * `compactionCount` is how often the conversation lost its context and went
 * on: the compaction markers inside this session, plus one for each earlier
 * part archived as a session of its own.
 */
export function linksFor(lineage: SessionLineage, header: SessionHeader): SessionLinks {
  const parent = lineage.parentOf(header.id);
  const previous = lineage.previousOf(header.id);
  const next = lineage.nextOf(header.id);
  const subagents = lineage.subagentsOf(header.id).length;
  const chain = lineage.chainOf(header.id);
  const compactions = header.compactions + Math.max(0, chain.indexOf(header.id));
  return {
    ...(parent ? { parentSessionId: parent } : {}),
    ...(previous ? { continuesSessionId: previous } : {}),
    ...(next ? { continuedBySessionId: next } : {}),
    ...(subagents > 0 ? { subagentCount: subagents } : {}),
    ...(compactions > 0 ? { compactionCount: compactions } : {}),
  };
}
