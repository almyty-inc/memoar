/**
 * What account sync keeps per service between passes, the desktop app's
 * `state.rs`. Only stamps and counts: which conversations were fetched at
 * which change, how far today's allowance went, and how the last pass ended.
 * No cookie, token or conversation text is ever kept here.
 */
import type { FileRef, Summary } from "../services/types.js";

/** How the last pass ended, which the popup shows. */
export type Health =
  | { kind: "ok" }
  | { kind: "needsSignIn" }
  | { kind: "throttled"; until: number }
  | { kind: "capped" }
  | { kind: "failed"; message: string };

export type FileStatus =
  | { kind: "pending" }
  | { kind: "fetched" }
  | { kind: "failed"; tries: number; retryAt: number }
  | { kind: "notFetched"; reason: string };

export interface FileEntry {
  file: FileRef;
  status: FileStatus;
}

export interface Inventory {
  scope: string;
  items: Summary[];
}

export interface SyncState {
  /** The person switched this service on and has not switched it off. */
  connected: boolean;
  paused: boolean;
  /** Conversation id to the change stamp it was fetched at. */
  known: Map<string, string>;
  /** A completed listing allows early stopping at a known stamp. */
  backfilled: boolean;
  lastSyncAt: number | null;
  retryAt: number | null;
  health: Health;
  /** Throttled passes in a row, which doubles the wait each time. */
  strikes: number;
  /** The UTC day `fetchedToday` counts, as `YYYY-MM-DD`. */
  day: string | null;
  fetchedToday: number;
  /** Unreadable stamps retry after fresh work, so they cannot fill every batch. */
  deferred: Map<string, string>;
  /** Virtual time of the next conversation credit. */
  nextSlot: number | null;
  slowdown: number;
  /** First id in the listing and the first offset still needing a fetch. */
  resume: [string, number] | null;
  skipped: number;
  inventory: Inventory | null;
  files: Map<string, FileEntry>;
  filesIndexed: boolean;
  filesRules: number;
  /** A one-pass preference, never persisted. */
  preferredFile: string | null;
}

export function emptyState(): SyncState {
  return {
    connected: false,
    paused: false,
    known: new Map(),
    backfilled: false,
    lastSyncAt: null,
    retryAt: null,
    health: { kind: "ok" },
    strikes: 0,
    day: null,
    fetchedToday: 0,
    deferred: new Map(),
    nextSlot: null,
    slowdown: 0,
    resume: null,
    skipped: 0,
    inventory: null,
    files: new Map(),
    filesIndexed: false,
    filesRules: 0,
    preferredFile: null,
  };
}

/** The UTC calendar day of an instant. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

const MINUTE = 60_000;
/** How often a connected service is read again. */
export const PASS_INTERVAL = 30 * MINUTE;

/** A backfill with credits to spend comes back sooner. */
export function interval(state: SyncState): number {
  return !state.backfilled && state.nextSlot !== null && state.slowdown === 0 && state.skipped === 0
    ? 15 * MINUTE
    : PASS_INTERVAL;
}

/** Whether a pass may run now, by its state alone. */
export function due(state: SyncState, now: number): boolean {
  if (!state.connected || state.paused || (state.nextSlot !== null && state.nextSlot > now)) return false;
  switch (state.health.kind) {
    case "needsSignIn":
      return false;
    case "throttled":
      return now >= state.health.until;
    case "capped":
      return state.day !== utcDay(now);
    default:
      return true;
  }
}

/** Whether a scheduled pass should run: due, and the last one far enough behind. */
export function scheduled(state: SyncState, now: number): boolean {
  if (!due(state, now)) return false;
  switch (state.health.kind) {
    case "failed":
      return state.retryAt === null || now >= state.retryAt;
    case "throttled":
    case "capped":
      return true;
    default:
      return state.lastSyncAt === null || now - state.lastSyncAt >= interval(state);
  }
}
