import { describe, expect, it } from "vitest";
import { budget, DEFAULT_LIMITS, Jitter, Paced, slowed, waitAfter } from "../src/sync/pacing.js";
import { due, emptyState, interval, PASS_INTERVAL, scheduled, utcDay } from "../src/sync/state.js";
import { FakeClock, FakeTransport, ok } from "./fakes.js";

const MINUTE = 60_000;

describe("pacing", () => {
  it("keeps the jitter within its bounds", () => {
    const jitter = new Jitter(7n);
    const all = Array.from({ length: 500 }, () => jitter.between(1000, 3000));
    expect(all.every((pause) => pause >= 1000 && pause <= 3000)).toBe(true);
    expect(all.some((pause) => pause < 1500)).toBe(true);
    expect(all.some((pause) => pause > 2500)).toBe(true);
    expect(jitter.between(5, 5)).toBe(5);
    expect(Jitter.fromTime().between(0, 10)).toBeLessThanOrEqual(10);
  });

  it("doubles the wait after each throttle and stops at the cap", () => {
    const limits = DEFAULT_LIMITS;
    expect(waitAfter(limits, 1, null)).toBe(15 * MINUTE);
    expect(waitAfter(limits, 2, null)).toBe(30 * MINUTE);
    expect(waitAfter(limits, 3, null)).toBe(60 * MINUTE);
    expect(waitAfter(limits, 40, null)).toBe(limits.maxBackoff);
    expect(waitAfter(limits, 1, 120_000)).toBe(120_000);
    expect(waitAfter(limits, 1, 10 * 86_400_000)).toBe(10 * 86_400_000);
    expect(waitAfter(limits, 2, 2000)).toBe(limits.backoff * 2);
  });

  it("spreads 400 a day as one credit every 3 minutes 36 seconds, carrying at most 12", () => {
    const now = Date.UTC(2027, 0, 1, 12);
    const fresh = budget(DEFAULT_LIMITS, now, emptyState());
    expect(fresh).toEqual({ slot: now - 216_000 * 11, period: 216_000, count: 12 });
    const state = { ...emptyState(), nextSlot: now - 216_000 * 2 };
    expect(budget(DEFAULT_LIMITS, now, state).count).toBe(3);
    expect(budget(DEFAULT_LIMITS, now, { ...state, nextSlot: now + 1 }).count).toBe(0);
    expect(budget(DEFAULT_LIMITS, now, { ...emptyState(), slowdown: 1 }).count).toBe(6);
    expect(budget(DEFAULT_LIMITS, now, { ...emptyState(), slowdown: 5 }).count).toBe(3);
    expect(budget(DEFAULT_LIMITS, now, { ...emptyState(), fetchedToday: 395 }).count).toBe(5);
  });

  it("slows the pause under pressure", () => {
    expect(slowed(DEFAULT_LIMITS, 1)).toMatchObject({ minDelay: 2000, maxDelay: 6000 });
    expect(slowed(DEFAULT_LIMITS, 9)).toMatchObject({ minDelay: 4000, maxDelay: 12000 });
  });

  it("pauses before every request but the first", async () => {
    const clock = new FakeClock();
    const paced = new Paced(new FakeTransport(() => ok({})), clock, new Jitter(3n), DEFAULT_LIMITS);
    for (let at = 0; at < 3; at += 1) await paced.send({ url: "https://a.test/" });
    expect(paced.sent).toBe(3);
    expect(clock.slept).toHaveLength(2);
  });
});

describe("when a pass is due", () => {
  const now = Date.UTC(2027, 0, 1, 12);
  const on = { ...emptyState(), connected: true };

  it("never while off, paused, signed out or waiting for a credit", () => {
    expect(due(emptyState(), now)).toBe(false);
    expect(due({ ...on, paused: true }, now)).toBe(false);
    expect(due({ ...on, health: { kind: "needsSignIn" } }, now)).toBe(false);
    expect(due({ ...on, nextSlot: now + 1 }, now)).toBe(false);
    expect(due(on, now)).toBe(true);
  });

  it("after a throttle ends, and on the next UTC day once capped", () => {
    expect(due({ ...on, health: { kind: "throttled", until: now + 1 } }, now)).toBe(false);
    expect(scheduled({ ...on, health: { kind: "throttled", until: now } }, now)).toBe(true);
    expect(due({ ...on, health: { kind: "capped" }, day: utcDay(now) }, now)).toBe(false);
    expect(scheduled({ ...on, health: { kind: "capped" }, day: "2026-12-31" }, now)).toBe(true);
  });

  it("every 30 minutes, every 15 during a backfill, and five minutes after a failure", () => {
    expect(scheduled({ ...on, lastSyncAt: now - 29 * MINUTE, backfilled: true }, now)).toBe(false);
    expect(scheduled({ ...on, lastSyncAt: now - 30 * MINUTE, backfilled: true }, now)).toBe(true);
    const backfilling = { ...on, lastSyncAt: now - 15 * MINUTE, nextSlot: now - 1 };
    expect(interval(backfilling)).toBe(15 * MINUTE);
    expect(interval({ ...backfilling, slowdown: 1 })).toBe(PASS_INTERVAL);
    expect(scheduled(backfilling, now)).toBe(true);
    expect(scheduled({ ...on, health: { kind: "failed", message: "x" }, retryAt: now + 1 }, now)).toBe(false);
    expect(scheduled({ ...on, health: { kind: "failed", message: "x" }, retryAt: null }, now)).toBe(true);
    expect(scheduled(on, now)).toBe(true);
  });
});
