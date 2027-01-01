/**
 * A service's sync state in storage, as plain JSON: maps become objects of
 * own keys, read back into `Map`s so no provider id can touch a prototype.
 */
import { emptyState, type FileEntry, type Health, type Inventory, type SyncState } from "../sync/state.js";
import type { Kv } from "./kv.js";

interface StoredState {
  connected?: boolean;
  paused?: boolean;
  known?: [string, string][];
  backfilled?: boolean;
  lastSyncAt?: number | null;
  retryAt?: number | null;
  health?: Health;
  strikes?: number;
  day?: string | null;
  fetchedToday?: number;
  deferred?: [string, string][];
  nextSlot?: number | null;
  slowdown?: number;
  resume?: [string, number] | null;
  skipped?: number;
  inventory?: Inventory | null;
  files?: [string, FileEntry][];
  filesIndexed?: boolean;
  filesRules?: number;
}

export function encodeState(state: SyncState): StoredState {
  return {
    connected: state.connected,
    paused: state.paused,
    known: [...state.known],
    backfilled: state.backfilled,
    lastSyncAt: state.lastSyncAt,
    retryAt: state.retryAt,
    health: state.health,
    strikes: state.strikes,
    day: state.day,
    fetchedToday: state.fetchedToday,
    deferred: [...state.deferred],
    nextSlot: state.nextSlot,
    slowdown: state.slowdown,
    resume: state.resume,
    skipped: state.skipped,
    inventory: state.inventory,
    files: [...state.files],
    filesIndexed: state.filesIndexed,
    filesRules: state.filesRules,
  };
}

/** Every field defaults, so state from an older build still reads. */
export function decodeState(stored: StoredState | undefined): SyncState {
  const state = emptyState();
  if (!stored) return state;
  return {
    ...state,
    connected: stored.connected ?? false,
    paused: stored.paused ?? false,
    known: new Map(stored.known ?? []),
    backfilled: stored.backfilled ?? false,
    lastSyncAt: stored.lastSyncAt ?? null,
    retryAt: stored.retryAt ?? null,
    health: stored.health ?? { kind: "ok" },
    strikes: stored.strikes ?? 0,
    day: stored.day ?? null,
    fetchedToday: stored.fetchedToday ?? 0,
    deferred: new Map(stored.deferred ?? []),
    nextSlot: stored.nextSlot ?? null,
    slowdown: stored.slowdown ?? 0,
    resume: stored.resume ?? null,
    skipped: stored.skipped ?? 0,
    inventory: stored.inventory ?? null,
    files: new Map(stored.files ?? []),
    filesIndexed: stored.filesIndexed ?? false,
    filesRules: stored.filesRules ?? 0,
  };
}

export class StateStore {
  constructor(private readonly kv: Kv) {}

  private key(serviceId: string): string {
    return `state:${serviceId}`;
  }

  async load(serviceId: string): Promise<SyncState> {
    return decodeState(await this.kv.get<StoredState>(this.key(serviceId)));
  }

  async save(serviceId: string, state: SyncState): Promise<void> {
    await this.kv.set(this.key(serviceId), encodeState(state));
  }

  /** Forgets everything but that the service exists: what switching it off does. */
  async reset(serviceId: string): Promise<void> {
    await this.kv.remove([this.key(serviceId)]);
  }
}
