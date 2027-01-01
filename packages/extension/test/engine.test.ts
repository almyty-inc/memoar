import { describe, expect, it } from "vitest";
import { chatgpt } from "../src/services/chatgpt.js";
import { claude } from "../src/services/claude.js";
import { run } from "../src/sync/engine.js";
import { DEFAULT_LIMITS, Jitter } from "../src/sync/pacing.js";
import { emptyState, type SyncState } from "../src/sync/state.js";
import { chatgptRoute, FakeClock, FakeTransport, MemorySink, ok, status, type Route } from "./fakes.js";

function connected(): SyncState {
  return { ...emptyState(), connected: true };
}

async function pass(route: Route, state: SyncState, clock = new FakeClock(), sink = new MemorySink(), service = chatgpt) {
  const transport = new FakeTransport(route);
  const outcome = await run(service, transport, state, sink, clock, DEFAULT_LIMITS, new Jitter(11n));
  return { outcome, transport, sink, clock };
}

const HOUR = 3_600_000;

describe("a pass", () => {
  it("fetches at most the credits it has, then the rest over later passes, remembering each stamp", async () => {
    const state = connected();
    const clock = new FakeClock();
    const first = await pass(chatgptRoute(20), state, clock);
    expect(first.outcome.fetched).toBe(12);
    expect([...first.sink.conversations.keys()]).toEqual(Array.from({ length: 12 }, (_, at) => `c${at}`));
    expect(state.known.get("c0")).toBe("2000");
    expect(state.backfilled).toBe(false);
    expect(state.health).toEqual({ kind: "ok" });
    clock.at += 8 * 216_000;
    const second = await pass(chatgptRoute(20), state, clock);
    expect(second.outcome.fetched).toBe(8);
    expect(state.backfilled).toBe(true);
    expect(state.known.size).toBe(20);
  });

  it("later fetches only what changed and stops listing at the first unchanged conversation", async () => {
    const state = connected();
    const clock = new FakeClock();
    await pass(chatgptRoute(5), state, clock);
    expect(state.backfilled).toBe(true);
    clock.at += HOUR;
    const later = await pass(chatgptRoute(5, (index) => (index === 0 ? 9999 : 2000 - index)), state, clock);
    expect(later.outcome.fetched).toBe(1);
    expect(later.transport.paths().filter((path) => path.startsWith("/backend-api/conversations?offset="))).toHaveLength(2);
  });

  it("sends one request at a time with a pause of one to three seconds", async () => {
    const { clock, outcome } = await pass(chatgptRoute(3), connected());
    expect(clock.slept).toHaveLength(outcome.requests - 1);
    expect(clock.slept.every((pause) => pause >= 1000 && pause <= 3000)).toBe(true);
  });

  it("stops at 400 a UTC day and resumes on the next", async () => {
    const state = { ...connected(), day: "2027-01-01", fetchedToday: 399 };
    const clock = new FakeClock();
    const capped = await pass(chatgptRoute(20), state, clock);
    expect(capped.outcome.fetched).toBe(1);
    expect(state.health).toEqual({ kind: "capped" });
    clock.at += HOUR;
    expect((await pass(chatgptRoute(20), state, clock)).outcome.requests).toBe(0);
    clock.at = Date.UTC(2027, 0, 2, 1);
    expect((await pass(chatgptRoute(20), state, clock)).outcome.fetched).toBe(12);
    expect(state.fetchedToday).toBe(12);
  });

  it("backs off after a throttle, doubling each time in a row, and keeps what was fetched", async () => {
    const state = connected();
    const clock = new FakeClock();
    const throttled = chatgptRoute(20, undefined, (request) => (request.url.endsWith("/conversation/c2") ? status(429) : undefined));
    await pass(throttled, state, clock);
    expect(state.known.size).toBe(2);
    expect(state.health).toEqual({ kind: "throttled", until: clock.at + 15 * 60_000 });
    expect(state.slowdown).toBe(1);
    clock.at += HOUR;
    await pass(throttled, state, clock);
    expect(state.health).toEqual({ kind: "throttled", until: clock.at + 30 * 60_000 });
    await pass(chatgptRoute(1, undefined, () => status(429, 7200)), state, clock);
    expect(state.health).toMatchObject({ kind: "throttled" });
  });

  it("asks for sign-in when the session expired", async () => {
    const state = connected();
    await pass(() => status(401), state);
    expect(state.health).toEqual({ kind: "needsSignIn" });
    const claudeState = connected();
    await pass(() => status(403), claudeState, undefined, undefined, claude);
    expect(claudeState.health).toEqual({ kind: "needsSignIn" });
  });

  it("skips a conversation in an unknown shape and tries it again after fresh work", async () => {
    const state = connected();
    const route = chatgptRoute(3, undefined, (request) => (request.url.endsWith("/conversation/c1") ? ok({ nope: 1 }) : undefined));
    await pass(route, state);
    expect(state.skipped).toBe(1);
    expect(state.deferred.get("c1")).toBe("1999");
    expect(state.backfilled).toBe(false);
    expect(state.known.has("c1")).toBe(false);
  });

  it("fails the pass with a clear reason when the list changed shape, and retries in five minutes", async () => {
    const state = connected();
    const clock = new FakeClock();
    await pass(() => ok({ conversations: [] }), state, clock);
    expect(state.health).toEqual({ kind: "failed", message: "The service changed how it answers (the conversation list has no `items`). Update memoar" });
    expect(state.retryAt).toBe(clock.at + 5 * 60_000);
  });

  it("does not loop on a service that ignores the cursor", async () => {
    const state = connected();
    const same = (request: { url: string }) => (request.url.includes("/conversations?")
      ? ok({ items: [{ id: "a", update_time: 1 }], total: 1000 })
      : ok({ mapping: {} }));
    const { transport } = await pass(same, state);
    expect(transport.paths().filter((path) => path.includes("/conversations?")).length).toBeLessThan(5);
  });

  it("keeps progress after every conversation and stops when the sink cannot keep one", async () => {
    const sink = new MemorySink();
    await pass(chatgptRoute(3), connected(), undefined, sink);
    expect(sink.checkpoints).toBeGreaterThanOrEqual(4);
    const failing = new MemorySink();
    failing.failStore = true;
    const state = connected();
    await pass(chatgptRoute(3), state, undefined, failing);
    expect(state.health).toEqual({ kind: "failed", message: "Could not keep a conversation: disk full" });
  });

  it("resumes a capped listing at the page it left", async () => {
    const state = connected();
    const clock = new FakeClock();
    await pass(chatgptRoute(250), state, clock);
    expect(state.resume).toBeNull();
    clock.at += 12 * 216_000;
    await pass(chatgptRoute(250), state, clock);
    clock.at += 12 * 216_000;
    const third = await pass(chatgptRoute(250), state, clock);
    expect(third.outcome.fetched).toBe(12);
  });
});

describe("Claude's inventory", () => {
  const chats = Array.from({ length: 3 }, (_, at) => ({ uuid: `u${at}`, updated_at: `2026-12-0${3 - at}`, created_at: `2026-0${3 - at}-01` }));
  const route: Route = (request) => {
    if (request.url.endsWith("/api/organizations")) return ok([{ uuid: "org", capabilities: ["chat"] }]);
    if (request.url.includes("/chat_conversations?")) return ok(chats);
    if (request.url.endsWith("/api/f/contents")) return ok(btoa("%PDF-1.7"));
    return ok({ chat_messages: [{ files_v2: [{ file_uuid: `f-${request.url.split("/").pop()?.split("?")[0] ?? ""}`, original_asset: { url: "/api/f/contents" } }] }] });
  };

  it("checks the oldest chat first, keeps the inventory, and spends leftover credits on files", async () => {
    const state = connected();
    const clock = new FakeClock();
    const { sink, outcome } = await pass(route, state, clock, new MemorySink(), claude);
    expect([...sink.conversations.keys()]).toEqual(["u2", "u0", "u1"]);
    expect(outcome.files).toBe(3);
    expect(state.files.get("f-u0")?.status).toEqual({ kind: "fetched" });
    expect(state.backfilled).toBe(true);
    expect(state.inventory).toBeNull();
    expect(state.fetchedToday).toBe(6);
  });
});
