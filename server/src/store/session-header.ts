import type { ArchivedSession, SessionHeader } from "./context.js";

/**
 * The longest pause still counted as time spent in a session.
 *
 * A session left open over a weekend and picked up again is not three days of
 * work. The wall-clock span between the first and the last turn said it was:
 * one Claude Code session read "209,850 minutes".
 */
export const ACTIVE_GAP_SECONDS = 30 * 60;

/** Block names that mark a compaction: Claude Code's boundary and Codex's item. */
export const COMPACTION_BLOCK_NAMES: readonly string[] = ["compact_boundary", "compaction"];

function dated(values: readonly string[]): number[] {
  return values.map((value) => new Date(value).valueOf()).filter((value) => Number.isFinite(value));
}

/** The sum of the gaps between consecutive stamps that are no longer than `ACTIVE_GAP_SECONDS`. */
export function activeSeconds(stamps: readonly number[]): number {
  const sorted = [...stamps].sort((left, right) => left - right);
  let total = 0;
  for (let index = 1; index < sorted.length; index += 1) {
    const gap = (sorted[index]! - sorted[index - 1]!) / 1000;
    if (gap <= ACTIVE_GAP_SECONDS) total += gap;
  }
  return Math.round(total);
}

/** The list row of a session that is already loaded, turns and all. */
export function headerOf(session: ArchivedSession): SessionHeader {
  const { turns, ...rest } = session;
  const stamps = dated(turns.map((turn) => turn.createdAt));
  return {
    ...rest,
    turnCount: turns.length,
    firstTurnAt: stamps.length ? new Date(Math.min(...stamps)).toISOString() : null,
    lastTurnAt: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    activeSeconds: activeSeconds(stamps),
    compactions: turns.filter((turn) => turn.blocks.some((block) => block.kind === "system" && COMPACTION_BLOCK_NAMES.includes(block.name ?? ""))).length,
  };
}
