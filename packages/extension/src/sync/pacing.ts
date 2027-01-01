/**
 * How fast account sync asks, the desktop app's `pacing.rs`: one request at a
 * time, a pause of one to three seconds with jitter between requests, 400
 * conversation fetches per service per UTC day spread across the day, and a
 * doubling wait after the service says "too many".
 */
import type { Request, Response, Transport } from "../services/types.js";
import type { SyncState } from "./state.js";

const SECOND = 1000;

export interface Limits {
  readonly minDelay: number;
  readonly maxDelay: number;
  /** Conversations fetched per service per day. */
  readonly dailyCap: number;
  /** List pages read in one pass, a bound on a list that never ends. */
  readonly pageCap: number;
  /** The first wait after a throttle, doubled for each one in a row. */
  readonly backoff: number;
  readonly maxBackoff: number;
}

export const DEFAULT_LIMITS: Limits = {
  minDelay: 1 * SECOND,
  maxDelay: 3 * SECOND,
  dailyCap: 400,
  pageCap: 200,
  backoff: 15 * 60 * SECOND,
  maxBackoff: 24 * 60 * 60 * SECOND,
};

export interface Budget {
  /** Virtual time of the next credit, in epoch milliseconds. */
  slot: number;
  /** Milliseconds between credits. */
  period: number;
  count: number;
}

/**
 * Spread the daily allowance across the day. Carry at most 12 credits through
 * idle time so waking the machine cannot unleash a full backlog.
 */
export function budget(limits: Limits, now: number, state: SyncState): Budget {
  const periodSeconds = Math.ceil(86400 / Math.max(limits.dailyCap, 1));
  const period = periodSeconds * SECOND;
  const oldest = now - period * 11;
  const slot = Math.max(state.nextSlot ?? oldest, oldest);
  const available = slot > now ? 0 : 1 + Math.floor(Math.trunc((now - slot) / SECOND) / periodSeconds);
  const count = Math.min(available, 12 >> Math.min(state.slowdown, 2), Math.max(0, limits.dailyCap - state.fetchedToday));
  return { slot, period, count };
}

/** Each throttle in recent memory doubles the pause between requests, up to four times. */
export function slowed(limits: Limits, pressure: number): Limits {
  const factor = 1 << Math.min(pressure, 2);
  return { ...limits, minDelay: limits.minDelay * factor, maxDelay: limits.maxDelay * factor };
}

/**
 * How long to wait after the `strikes`-th throttle in a row, or what the
 * service asked for when that is longer than the minimum.
 */
export function waitAfter(limits: Limits, strikes: number, asked: number | null): number {
  const doubled = limits.backoff * 2 ** Math.min(Math.max(strikes - 1, 0), 16);
  // A short Retry-After on every pass can cause a large history to be listed
  // again every minute. Give repeated throttles a full rest.
  if (asked !== null && strikes > 1) return Math.max(asked, Math.min(doubled, limits.maxBackoff));
  if (asked !== null) return asked;
  return Math.min(doubled, limits.maxBackoff);
}

/** Time, which the tests replace so no test sleeps. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const MASK = (1n << 64n) - 1n;

/** A small xorshift64 generator for the jitter. Not for anything secret. */
export class Jitter {
  private state: bigint;

  constructor(seed: bigint) {
    this.state = (seed | 1n) & MASK;
  }

  static fromTime(): Jitter {
    return new Jitter(BigInt(Date.now()) * 1_000_003n + BigInt(Math.floor(Math.random() * 1e9)));
  }

  private next(): bigint {
    let x = this.state;
    x ^= (x << 13n) & MASK;
    x ^= x >> 7n;
    x ^= (x << 17n) & MASK;
    this.state = x;
    return x;
  }

  /** A duration between `low` and `high` milliseconds, both included. */
  between(low: number, high: number): number {
    const span = Math.max(0, Math.floor(high - low));
    if (span === 0) return low;
    return low + Number(this.next() % BigInt(span + 1));
  }
}

/** A transport that waits between requests and counts them. */
export class Paced implements Transport {
  sent = 0;

  constructor(
    private readonly inner: Transport,
    private readonly clock: Clock,
    private readonly jitter: Jitter,
    private readonly limits: Limits,
  ) {}

  async send(request: Request): Promise<Response> {
    if (this.sent > 0) await this.clock.sleep(this.jitter.between(this.limits.minDelay, this.limits.maxDelay));
    this.sent += 1;
    return this.inner.send(request);
  }
}
