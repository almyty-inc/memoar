/**
 * Which listed conversations changed since the last pass, the listing half of
 * the desktop app's `engine.rs` and `inventory.rs`.
 */
import type { Account, Service, Summary, Transport } from "../services/types.js";
import type { Limits } from "./pacing.js";
import type { SyncState } from "./state.js";

export interface Changes {
  /** Newest first, the ones to fetch. */
  changed: Summary[];
  /** Whether the list was read to its end. */
  complete: boolean;
}

function sameItems(cache: Summary[], page: Summary[]): boolean {
  return page.every((item, at) => {
    const kept = cache[at];
    return kept !== undefined && kept.id === item.id && kept.updated === item.updated && kept.created === item.created;
  });
}

/** Inventory a service once during backfill, and revalidate its head on every pass. */
export async function inventoryChanges(
  service: Service, transport: Transport, state: SyncState, account: Account, limits: Limits,
): Promise<Changes> {
  let items: Summary[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let complete = false;
  for (let read = 0; read < limits.pageCap; read += 1) {
    const page = await service.list(transport, account, cursor);
    const cache = state.inventory;
    if (cursor === null && cache !== null && cache.scope === account.scope && sameItems(cache.items, page.items)
      && (page.next !== null || cache.items.length === page.items.length)) {
      items = [...cache.items];
      complete = true;
      break;
    }
    state.inventory = null;
    const before = items.length;
    for (const item of page.items) if (!seen.has(item.id)) { seen.add(item.id); items.push(item); }
    if (page.next === null) { complete = true; break; }
    if (items.length === before) break;
    cursor = page.next;
  }
  // Repeated or capped listings are never cached as complete.
  if (complete) {
    state.resume = null;
    state.inventory = { scope: account.scope, items: [...items] };
  }
  const unknown = items.filter((item) => state.known.get(item.id) !== item.updated);
  const changed = unknown.filter((item) => state.deferred.get(item.id) !== item.updated);
  const deferred = unknown.filter((item) => state.deferred.get(item.id) === item.updated);
  // One place for the oldest missing chat. Remaining places follow recent activity.
  let oldest = -1;
  changed.forEach((item, at) => {
    const kept = changed[oldest];
    if (oldest < 0 || (kept !== undefined && (item.created ?? item.updated) < (kept.created ?? kept.updated))) oldest = at;
  });
  if (oldest > 0) changed.unshift(...changed.splice(oldest, 1));
  if (complete) {
    state.deferred.clear();
    changed.push(...deferred);
  }
  return { changed, complete };
}

/** The listed conversations whose stamp differs from the kept one, newest first. */
export async function changes(
  service: Service, transport: Transport, state: SyncState, account: Account, limits: Limits, wanted: number,
): Promise<Changes> {
  if (service.inventoryFirst && !state.backfilled) return inventoryChanges(service, transport, state, account, limits);
  const seen = new Set<string>();
  const changed: Summary[] = [];
  const deferred: Summary[] = [];
  let cursor: string | null = null;
  const resume = state.resume;
  state.resume = null;
  let head: string | null = null;
  let jumped = false;
  for (let read = 0; read < limits.pageCap; read += 1) {
    const page = await service.list(transport, account, cursor);
    if (cursor === null) head = page.items[0]?.id ?? null;
    const firstChange = changed.length === 0 && cursor !== null ? offsetOf(cursor) : null;
    let newHere = 0;
    let reachedKnown = false;
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      newHere += 1;
      if (state.known.get(item.id) === item.updated) reachedKnown = true;
      else if (state.deferred.get(item.id) === item.updated) deferred.push(item);
      else changed.push(item);
    }
    if (state.resume === null && changed.length > 0 && head !== null && firstChange !== null) {
      state.resume = [head, firstChange];
    }
    // The list runs newest change first: past the first unchanged
    // conversation, none has changed. Only after the first full backfill.
    if (state.backfilled && reachedKnown) return { changed, complete: true };
    // A provider ignoring the cursor can repeat a page forever.
    if (newHere === 0 && page.next !== null) return { changed, complete: false };
    if (page.next === null) {
      // Confirm skipped pages once before declaring the history complete.
      if (changed.length <= wanted) state.resume = null;
      if (!jumped) {
        state.deferred.clear();
        changed.push(...deferred);
      }
      return { changed, complete: !jumped };
    }
    if (changed.length >= wanted) return { changed, complete: false };
    // Only resume a stable, known prefix. A new head invalidates the offset.
    const next = offsetOf(page.next);
    if (cursor === null && changed.length === 0 && resume !== null && head === resume[0]
      && next !== null && resume[1] > next) {
      cursor = String(resume[1]);
      jumped = true;
    } else {
      cursor = page.next;
    }
  }
  return { changed, complete: false };
}

function offsetOf(cursor: string): number | null {
  return /^\d+$/u.test(cursor) ? Number(cursor) : null;
}
