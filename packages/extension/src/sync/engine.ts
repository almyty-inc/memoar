/**
 * One sync pass for one service, the desktop app's `engine.rs`: check the
 * sign-in, list what changed, fetch it within the allowance, hand it to the
 * sink, then spend what is left on attachment files.
 *
 * It knows nothing about tabs or storage: requests go through a `Transport`
 * and conversations to a `Sink`, so the tests drive it with fakes.
 */
import { describe, SyncError } from "../services/http.js";
import type { FileRef, Service, ServiceInfo, Summary, Transport } from "../services/types.js";
import { changes } from "./changes.js";
import { downloadFiles, registerFiles, type Leftover } from "./file-pass.js";
import { budget as budgetOf, type Clock, type Jitter, type Limits, Paced, slowed, waitAfter } from "./pacing.js";
import { type Health, type SyncState, utcDay } from "./state.js";

/** One fetched attachment file. */
export interface Download {
  file: FileRef;
  bytes: Uint8Array;
  contentType: string | null;
}

/** Where fetched conversations and files go: masked, then into the outbox. */
export interface Sink {
  store(service: ServiceInfo, summary: Summary, body: string): Promise<void>;
  storeFile(service: ServiceInfo, download: Download): Promise<void>;
  /** A stored conversation's body, to list attachments of ones kept before files were. */
  stored(id: string): Promise<string | null>;
  /** Called after every change to `state`, so a pass cut short keeps its progress. */
  checkpoint(state: SyncState): Promise<void>;
}

export interface Outcome {
  fetched: number;
  files: number;
  requests: number;
}

const FIVE_MINUTES = 5 * 60_000;

/** Runs one pass, whatever the state says, and leaves the result in `state`. */
export async function run(
  service: Service, transport: Transport, state: SyncState, sink: Sink, clock: Clock, limits: Limits, jitter: Jitter,
): Promise<Outcome> {
  const start = clock.now();
  if (state.day !== utcDay(start)) {
    state.day = utcDay(start);
    state.fetchedToday = 0;
  }
  const budget = budgetOf(limits, start, state);
  const outcome: Outcome = { fetched: 0, files: 0, requests: 0 };
  if (budget.count === 0 && state.fetchedToday < limits.dailyCap) return outcome;
  const paced = new Paced(transport, clock, jitter, slowed(limits, state.slowdown));
  let failure: SyncError | null = null;
  try {
    const left = await pass(service, paced, state, sink, limits, budget, outcome);
    // Files only after the conversations, from the credits they left.
    if (left !== null) outcome.files = await downloadFiles(service, paced, state, sink, left, clock.now());
  } catch (error) {
    failure = error instanceof SyncError ? error : SyncError.store(error instanceof Error ? error.message : String(error));
  }
  outcome.requests = paced.sent;
  settle(state, failure, outcome, clock.now(), limits);
  await sink.checkpoint(state);
  return outcome;
}

function settle(state: SyncState, failure: SyncError | null, outcome: Outcome, now: number, limits: Limits): void {
  state.retryAt = null;
  if (failure === null) {
    state.strikes = 0;
    if (outcome.fetched + outcome.files > 0) state.slowdown = Math.max(0, state.slowdown - 1);
    state.lastSyncAt = now;
    state.health = state.fetchedToday >= limits.dailyCap ? { kind: "capped" } : { kind: "ok" };
  } else if (failure.kind === "signed-out") {
    state.health = { kind: "needsSignIn" };
  } else if (failure.kind === "throttled") {
    state.health = throttle(state, now, limits, failure.retryAfter);
  } else {
    state.retryAt = now + FIVE_MINUTES;
    state.health = { kind: "failed", message: describe(failure) };
  }
}

export function throttle(state: SyncState, now: number, limits: Limits, retryAfterSeconds: number | null): Health {
  state.strikes += 1;
  state.slowdown = Math.min(state.slowdown + 1, 2);
  const wait = waitAfter(limits, state.strikes, retryAfterSeconds === null ? null : retryAfterSeconds * 1000);
  return { kind: "throttled", until: now + wait };
}

/** The conversations of a pass. Null when today's allowance was spent before it began. */
async function pass(
  service: Service, transport: Transport, state: SyncState, sink: Sink, limits: Limits,
  budget: ReturnType<typeof budgetOf>, outcome: Outcome,
): Promise<Leftover | null> {
  if (state.fetchedToday >= limits.dailyCap) return null;
  const account = await service.account(transport);
  const wanted = budget.count;
  const listing = await changes(service, transport, state, account, limits, wanted);
  // Each fetch checkpoints a new stamp. Until all changes are stored, a
  // matching stamp on page one says nothing about the remaining pages.
  state.backfilled = false;
  const complete = listing.complete && listing.changed.length <= wanted;
  let skipped = 0;
  for (const summary of listing.changed.slice(0, wanted)) {
    // Charge attempts, including throttled or unreadable conversations.
    budget.slot += budget.period;
    budget.count -= 1;
    state.nextSlot = budget.slot;
    let body: string;
    try {
      body = await service.fetch(transport, account, summary);
    } catch (error) {
      // One conversation the code cannot read does not stop the rest.
      if (error instanceof SyncError && error.skipsOne) {
        skipped += 1;
        state.deferred.set(summary.id, summary.updated);
        continue;
      }
      throw error;
    }
    try {
      await sink.store(service.info, summary, body);
    } catch (error) {
      throw SyncError.store(error instanceof Error ? error.message : String(error));
    }
    registerFiles(service, state, summary.id, body);
    state.deferred.delete(summary.id);
    state.known.set(summary.id, summary.updated);
    state.fetchedToday += 1;
    outcome.fetched += 1;
    await sink.checkpoint(state);
  }
  state.skipped = skipped;
  state.backfilled = complete && skipped === 0;
  if (state.backfilled) state.inventory = null;
  return { account, budget };
}
