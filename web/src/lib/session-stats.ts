import type { SessionStats, SessionTurn } from './types';

/**
 * A pause longer than this is the person away, not the agent working. Active
 * time adds up the gaps between turns that are shorter. The archive uses the
 * same threshold for a summary's `durationMinutes` and the stats endpoint.
 */
export const IDLE_MINUTES = 30;
/** Bars in the activity strip. */
export const ACTIVITY_BUCKETS = 24;

const COMPACTED = /conversation (?:was |has been )?compacted|compacted (?:the )?conversation|being continued from a previous conversation|context compacted/iu;
const FILE_KEYS = ['file_path', 'path', 'target_file', 'filePath'];
const WRITING_TOOL = /^(edit|multiedit|write|write_file|create_file|str_replace|str_replace_editor|edit_file|replace|apply_patch|notebookedit)$/iu;

function stamp(value: string): number | null {
  const at = new Date(value).valueOf();
  return Number.isFinite(at) ? at : null;
}

/**
 * Figures for the turns at hand. The server answers the same question for a
 * whole session; this covers a session whose server has not, and is marked
 * incomplete while more turns wait to be loaded.
 */
export function statsFromTurns(turns: readonly SessionTurn[], complete: boolean, totals?: SessionStats['tokens']): SessionStats {
  let userPrompts = 0;
  let toolCalls = 0;
  let compactions = 0;
  const files = new Set<string>();
  const models = new Set<string>();
  const tokens = { input: 0, output: 0, cacheRead: 0 };
  const stamps: number[] = [];
  for (const turn of turns) {
    const at = stamp(turn.createdAt);
    if (at !== null) stamps.push(at);
    if (turn.model) models.add(turn.model);
    tokens.input += turn.tokens?.input ?? 0;
    tokens.output += turn.tokens?.output ?? 0;
    let compacted = false;
    let prompt = false;
    for (const block of turn.blocks) {
      if ((block.kind === 'text' || block.kind === 'system') && COMPACTED.test(block.text)) compacted = true;
      else if (block.kind === 'text' && turn.role === 'user' && block.text.trim()) prompt = true;
      if (block.kind === 'tool_call') {
        toolCalls += 1;
        if (WRITING_TOOL.test(block.name)) {
          const path = FILE_KEYS.map((key) => block.data[key]).find((value): value is string => typeof value === 'string' && value !== '');
          if (path) files.add(path);
        }
      }
      if (block.kind === 'diff' && block.path) files.add(block.path);
    }
    if (compacted) compactions += 1;
    else if (prompt) userPrompts += 1;
  }
  stamps.sort((left, right) => left - right);
  const first = stamps[0];
  const last = stamps.at(-1);
  return {
    turns: turns.length,
    userPrompts,
    toolCalls,
    compactions,
    filesTouched: files.size,
    firstTurnAt: first === undefined ? null : new Date(first).toISOString(),
    lastTurnAt: last === undefined ? null : new Date(last).toISOString(),
    spanMinutes: first === undefined || last === undefined ? 0 : Math.round((last - first) / 60_000),
    activeMinutes: activeMinutes(stamps),
    // The loader's running totals include cache reads, which a turn as the
    // page holds it does not.
    tokens: totals ? { ...totals } : tokens,
    models: [...models],
    activity: activity(stamps),
    complete,
  };
}

/** Minutes of work: gaps between turns, leaving out the pauses. */
export function activeMinutes(sorted: readonly number[]): number {
  let total = 0;
  for (let index = 1; index < sorted.length; index += 1) {
    const gap = (sorted[index]! - sorted[index - 1]!) / 60_000;
    if (gap <= IDLE_MINUTES) total += gap;
  }
  return Math.round(total);
}

/** Turns per slice of the session's span, oldest first. */
export function activity(sorted: readonly number[], buckets = ACTIVITY_BUCKETS): number[] {
  const counts: number[] = new Array<number>(buckets).fill(0);
  const first = sorted[0];
  const last = sorted.at(-1);
  if (first === undefined || last === undefined) return counts;
  const width = Math.max(1, last - first) / buckets;
  for (const at of sorted) counts[Math.min(buckets - 1, Math.floor((at - first) / width))]! += 1;
  return counts;
}

/** 950, 12.4K, 1.2M: short enough for a row, exact enough to compare. */
export function formatCompact(value: number): string {
  if (value < 1000) return String(Math.round(value));
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: value < 10_000 || (value >= 1e6 && value < 1e7) ? 1 : 0 }).format(value);
}

/** 45 min, 6 h 20 min, 3 d 4 h. Never a five-digit count of minutes. */
export function formatDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total < 1) return 'under a minute';
  if (total < 60) return `${total} min`;
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const rest = total % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`;
}
