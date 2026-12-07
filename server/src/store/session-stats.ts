import type { Turn } from "../../libs/canonical/src/generated.js";
import { ACTIVE_GAP_SECONDS, activeSeconds, COMPACTION_BLOCK_NAMES } from "./session-header.js";

/*
  Figures about one whole session, for the detail view's header.

  The web app computes the same figures from the turns it has loaded, and a
  long session is never fully loaded. This is that algorithm, with the same
  constants, run over every turn. Each store reduces a turn to a digest its own
  way (the Postgres store in SQL, so a 30,000-turn session never leaves the
  database as text), and both fold the digests here.
*/

/**
 * A pause longer than this is the person away, not the agent working. It is
 * the list's threshold, so the header and the list row show the same minutes.
 */
export const IDLE_MINUTES = ACTIVE_GAP_SECONDS / 60;
/** Bars in the activity strip. */
export const ACTIVITY_BUCKETS = 24;

/** Shared with the SQL in `postgres/session-stats.ts`, which runs it case-insensitively. */
export const COMPACTED_PATTERN =
  "conversation (?:was |has been )?compacted|compacted (?:the )?conversation|being continued from a previous conversation|context compacted";
/** Tool names that write a file. */
export const WRITING_TOOL_PATTERN =
  "^(edit|multiedit|write|write_file|create_file|str_replace|str_replace_editor|edit_file|replace|apply_patch|notebookedit)$";
/** Where a writing tool call names its file, first match wins. */
export const FILE_KEYS = ["file_path", "path", "target_file", "filePath"] as const;

const COMPACTED = new RegExp(COMPACTED_PATTERN, "iu");
const WRITING_TOOL = new RegExp(WRITING_TOOL_PATTERN, "iu");

export interface SessionStats {
  turns: number;
  userPrompts: number;
  toolCalls: number;
  compactions: number;
  filesTouched: number;
  firstTurnAt: string | null;
  lastTurnAt: string | null;
  spanMinutes: number;
  activeMinutes: number;
  tokens: { input: number; output: number; cacheRead: number };
  models: string[];
  activity: number[];
}

/** What the figures need from one turn. */
export interface TurnDigest {
  /** Epoch milliseconds, or null when the timestamp does not parse. */
  at: number | null;
  role: string;
  model: string | null;
  tokens: { input?: unknown; output?: unknown; cacheRead?: unknown } | null;
  /** A text or system block says the context was compacted. */
  compacted: boolean;
  /** A text block holds something other than whitespace. */
  hasText: boolean;
  toolCalls: number;
  files: readonly string[];
}

function stamp(value: string): number | null {
  const at = new Date(value).valueOf();
  return Number.isFinite(at) ? at : null;
}

function writtenFile(data: Record<string, unknown> | undefined): string | null {
  for (const field of FILE_KEYS) {
    const value = data?.[field];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

/** The digest of a turn held in full, as the memory store holds them. */
export function digestTurn(turn: Turn): TurnDigest {
  let compacted = false;
  let hasText = false;
  let toolCalls = 0;
  const files: string[] = [];
  for (const block of turn.blocks) {
    const text = block.text ?? "";
    if ((block.kind === "text" || block.kind === "system") && COMPACTED.test(text)) compacted = true;
    // The marker the list counts: Claude Code's boundary and Codex's item.
    if (block.kind === "system" && COMPACTION_BLOCK_NAMES.includes(block.name ?? "")) compacted = true;
    if (block.kind === "text" && text.trim() !== "") hasText = true;
    if (block.kind === "tool_call") {
      toolCalls += 1;
      const file = WRITING_TOOL.test(block.name ?? "") ? writtenFile(block.data) : null;
      if (file) files.push(file);
    }
    const diffPath = block.kind === "diff" ? block.data?.path : undefined;
    if (typeof diffPath === "string" && diffPath !== "") files.push(diffPath);
  }
  return {
    at: stamp(turn.createdAt),
    role: turn.role,
    model: turn.model ?? null,
    tokens: turn.tokens ?? null,
    compacted,
    hasText,
    toolCalls,
    files,
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Folds the digests of a session's turns, in turn order. */
export function statsFromDigests(digests: Iterable<TurnDigest>): SessionStats {
  let turns = 0;
  let userPrompts = 0;
  let toolCalls = 0;
  let compactions = 0;
  const files = new Set<string>();
  const models = new Set<string>();
  const tokens = { input: 0, output: 0, cacheRead: 0 };
  const stamps: number[] = [];
  for (const digest of digests) {
    turns += 1;
    if (digest.at !== null) stamps.push(digest.at);
    if (digest.model) models.add(digest.model);
    tokens.input += count(digest.tokens?.input);
    tokens.output += count(digest.tokens?.output);
    tokens.cacheRead += count(digest.tokens?.cacheRead);
    toolCalls += digest.toolCalls;
    for (const file of digest.files) files.add(file);
    if (digest.compacted) compactions += 1;
    else if (digest.role === "user" && digest.hasText) userPrompts += 1;
  }
  stamps.sort((left, right) => left - right);
  const first = stamps[0];
  const last = stamps.at(-1);
  return {
    turns,
    userPrompts,
    toolCalls,
    compactions,
    filesTouched: files.size,
    firstTurnAt: first === undefined ? null : new Date(first).toISOString(),
    lastTurnAt: last === undefined ? null : new Date(last).toISOString(),
    spanMinutes: first === undefined || last === undefined ? 0 : Math.round((last - first) / 60_000),
    activeMinutes: activeMinutes(stamps),
    tokens,
    models: [...models],
    activity: activity(stamps),
  };
}

/**
 * Minutes of work: the gaps between turns, leaving out the pauses. It is the
 * list's `activeSeconds` in minutes, so `durationMinutes` on a row and the
 * header's active time agree.
 */
export function activeMinutes(sorted: readonly number[]): number {
  return Math.round(activeSeconds(sorted) / 60);
}

/** Turns per slice of the session's span, oldest first. */
export function activity(sorted: readonly number[], buckets = ACTIVITY_BUCKETS): number[] {
  const counts = new Array<number>(buckets).fill(0);
  const first = sorted[0];
  const last = sorted.at(-1);
  if (first === undefined || last === undefined) return counts;
  const width = Math.max(1, last - first) / buckets;
  for (const at of sorted) counts[Math.min(buckets - 1, Math.floor((at - first) / width))]! += 1;
  return counts;
}
