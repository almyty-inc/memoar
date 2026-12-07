import type { Turn } from "../../libs/canonical/src/generated.js";

/**
 * When a session started and when it was last active, read off its turns.
 *
 * The seed dates every session with the time its file was captured, and most
 * parsers keep that. So the archive ordered and grouped sessions by when the
 * agent uploaded them: an Antigravity session whose one turn was on Nov 23 and
 * a Claude Code session from Jul 14 were both listed under "Today 11:36", the
 * minute they were captured. The turns say when the conversation happened.
 * With no dated turn the parser's dates stand.
 */
export function activitySpan(turns: readonly Turn[], fallback: { createdAt: string; updatedAt: string }): { createdAt: string; updatedAt: string } {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const turn of turns) {
    const at = Date.parse(turn.createdAt);
    if (!Number.isFinite(at)) continue;
    if (at < first) first = at;
    if (at > last) last = at;
  }
  if (!Number.isFinite(first)) return fallback;
  return { createdAt: new Date(first).toISOString(), updatedAt: new Date(last).toISOString() };
}
