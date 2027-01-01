import { describe, expect, it } from "vitest";
import { type Account, bindingOf } from "../src/archive/sign-in.js";
import { Controller } from "../src/controller.js";
import { handle, type BackgroundHost } from "../src/messages.js";
import { MemoryKv, ScopedKv } from "../src/store/kv.js";
import { Outbox } from "../src/store/outbox.js";
import { viewOf } from "../src/store/state-store.js";
import { status } from "../src/status.js";
import { FakeArchive, urlOf } from "./archive-fake.js";
import { chatgptRoute, FakeService, ok, type Route } from "./fakes.js";

const accountA: Account = { endpoint: "https://a.example.test/v1", apiKey: "memoar_a", apiKeyId: "ka", machineId: "machine-a", machineName: "n", email: null, owner: "user-a" };
const accountB: Account = { endpoint: "https://b.example.test/v1", apiKey: "memoar_b", apiKeyId: "kb", machineId: "machine-b", machineName: "n", email: null, owner: "user-b" };
const DAY = 86_400_000;

function setup(route: Route = chatgptRoute(3)) {
  const kv = new MemoryKv();
  const archives = new Map([[accountA.endpoint, new FakeArchive()], [accountB.endpoint, new FakeArchive()]]);
  const service = new FakeService(route);
  let now = Date.UTC(2027, 0, 1, 12);
  const controller = new Controller({
    kv,
    now: () => now,
    sleep: () => Promise.resolve(),
    seed: () => 7,
    transport: () => service,
    fetcher: (input, init) => archives.get(`${new URL(urlOf(input)).origin}/v1`)!.fetch(input, init),
  });
  return { kv, archives, service, controller, advance: (ms: number) => { now += ms; }, now: () => now };
}

const archiveOf = (archives: Map<string, FakeArchive>, account: Account) => archives.get(account.endpoint)!;
const outboxOf = (kv: MemoryKv, account: Account) => new Outbox(new ScopedKv(kv, bindingOf(account)));

describe("the controller", () => {
  it("does nothing before sign-in, then syncs a switched-on service and uploads it masked to that archive", async () => {
    const { controller, archives } = setup(chatgptRoute(3, (id) => ({ mapping: {}, note: `${id} key sk-proj-${"A1b2C3d4E5f6G7h8I9j0K1l2"}` })));
    await controller.connect("chatgpt");
    expect(await controller.session()).toBeNull();
    await controller.setAccount(accountA);
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    const uploads = [...archiveOf(archives, accountA).stored.values()];
    expect(uploads).toHaveLength(3);
    expect(uploads.every((upload) => upload.source === "chatgpt-web")).toBe(true);
    expect(uploads.map((upload) => new TextDecoder().decode(upload.bytes)).every((body) => body.includes("[REDACTED_TOKEN]"))).toBe(true);
    expect(archiveOf(archives, accountB).calls).toHaveLength(0);
    const shown = await status(controller, 0);
    expect(shown.services[0]).toMatchObject({ id: "chatgpt", connected: true, conversations: 3, waiting: 0, origin: "https://chatgpt.com" });
  });

  it("never hands a queue to another account: switching with uploads pending leaves them bound to the first", async () => {
    const { controller, archives, kv, advance } = setup(chatgptRoute(1));
    archiveOf(archives, accountA).rejectToken = true;
    await controller.setAccount(accountA);
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    expect(await outboxOf(kv, accountA).all()).toHaveLength(1);
    const host = backgroundHost(archiveOf(archives, accountA));
    await handle({ type: "signOut" }, controller, host);
    await controller.setAccount(accountB);
    advance(DAY);
    await controller.upload();
    await controller.tick();
    expect(archiveOf(archives, accountB).calls.filter((call) => call.path.startsWith("/ingest"))).toHaveLength(0);
    expect((await status(controller, 0)).services[0]).toMatchObject({ connected: false, waiting: 0 });
    expect(await outboxOf(kv, accountA).all()).toHaveLength(1);
    expect(await outboxOf(kv, accountB).all()).toHaveLength(0);
  });

  it("resumes the same account's own queue when it signs in again", async () => {
    const { controller, archives, kv, advance } = setup(chatgptRoute(1));
    const archive = archiveOf(archives, accountA);
    archive.rejectToken = true;
    await controller.setAccount(accountA);
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    await controller.setAccount(null);
    archive.rejectToken = false;
    await controller.setAccount({ ...accountA, apiKey: "memoar_a2" });
    advance(DAY);
    await controller.upload();
    expect(archive.stored.size).toBe(1);
    expect(await outboxOf(kv, accountA).all()).toHaveLength(0);
    expect(viewOf(await (await controller.session())!.states.load("chatgpt")).connected).toBe(true);
  });

  it("stops a pass at its next step when the person signs out during it", async () => {
    const { controller, archives, service, kv } = setup(chatgptRoute(5));
    await controller.setAccount(accountA);
    await controller.connect("chatgpt");
    service.onSend = (request) => {
      if (request.url.endsWith("/conversation/c1")) void controller.setAccount(null);
    };
    await controller.syncNow("chatgpt");
    const sentAfter = service.sent.findIndex((request) => request.url.endsWith("/conversation/c1"));
    expect(service.sent).toHaveLength(sentAfter + 1);
    expect(archiveOf(archives, accountA).calls.filter((call) => call.path.startsWith("/ingest"))).toHaveLength(0);
    expect((await outboxOf(kv, accountA).all()).length).toBeLessThanOrEqual(1);
  });

  it("masks again what was queued before the masks were made stricter", async () => {
    const { controller, archives, advance } = setup(chatgptRoute(1, () => ({ mapping: {}, note: "mail gina@example.test" })));
    const archive = archiveOf(archives, accountA);
    archive.rejectToken = true;
    await controller.setAccount(accountA);
    await controller.settings.setMasks({ secrets: true, emailAddresses: false, homePaths: false });
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    await controller.settings.setMasks({ secrets: true, emailAddresses: true, homePaths: false });
    archive.rejectToken = false;
    advance(DAY);
    await controller.upload();
    const [upload] = [...archive.stored.values()];
    expect(new TextDecoder().decode(upload!.bytes)).toContain("[REDACTED_EMAIL]");
    expect(new TextDecoder().decode(upload!.bytes)).not.toContain("gina@");
  });

  it("runs due passes on the tick, skips paused or off services, and reads a service again on browsing", async () => {
    const { controller, archives, advance, service } = setup();
    await controller.setAccount(accountA);
    await controller.tick();
    expect(service.sent).toHaveLength(0);
    await controller.setPaused("chatgpt", true);
    await controller.syncNow("chatgpt");
    expect(service.sent).toHaveLength(0);
    await controller.setPaused("chatgpt", false);
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    expect(archiveOf(archives, accountA).stored.size).toBe(3);
    const before = service.sent.length;
    await controller.nudge("https://chatgpt.com/c/c0abcdef-1");
    expect(service.sent).toHaveLength(before);
    advance(6 * 60_000);
    await controller.nudge("https://chatgpt.com/c/c0abcdef-1");
    expect(service.sent.length).toBeGreaterThan(before);
    await controller.nudge("https://example.test/");
    await controller.nudge("https://claude.ai/chat/x");
    await controller.disconnect("chatgpt");
    expect((await status(controller, 0)).services[0]?.connected).toBe(false);
    await controller.syncNow("gemini");
  });

  it("stops at 400 fetches a UTC day and resumes on the next", async () => {
    const { controller, service, advance, now } = setup(chatgptRoute(20));
    await controller.setAccount(accountA);
    const session = (await controller.session())!;
    const today = new Date(now()).toISOString().slice(0, 10);
    await session.states.save("chatgpt", JSON.stringify({ connected: true, day: today, fetchedToday: 399 }));
    await controller.syncNow("chatgpt");
    const fetched = () => service.sent.filter((request) => request.url.includes("/conversation/")).length;
    expect(fetched()).toBe(1);
    const capped = JSON.parse(await session.states.load("chatgpt")) as { health: { kind: string }; fetchedToday: number };
    expect(capped).toMatchObject({ health: { kind: "capped" }, fetchedToday: 400 });
    advance(60 * 60_000);
    await controller.tick();
    await controller.syncNow("chatgpt");
    expect(fetched()).toBe(1);
    advance(DAY);
    await controller.tick();
    expect(fetched()).toBe(13);
  });

  it("checks a signed-out service again once the person is back on the site", async () => {
    const { controller } = setup(() => ok({ items: [] }));
    await controller.setAccount(accountA);
    const session = (await controller.session())!;
    await session.states.save("chatgpt", JSON.stringify({ connected: true, health: { kind: "needsSignIn" } }));
    await controller.nudge("https://chatgpt.com/");
    expect(viewOf(await session.states.load("chatgpt")).health).toEqual({ kind: "ok" });
  });
});

function backgroundHost(archive: FakeArchive): BackgroundHost {
  return {
    version: "0.6.0",
    machineName: "n",
    signIn: { fetcher: archive.fetch, openTab: () => Promise.resolve(), sleep: () => Promise.resolve(), now: () => 0 },
  };
}

describe("the popup's requests", () => {
  it("answer with the status, and with a reason for a bad request", async () => {
    const { controller, archives } = setup();
    const host = backgroundHost(archiveOf(archives, accountA));
    await controller.setAccount(accountA);
    expect(await handle({ type: "status" }, controller, host)).toMatchObject({ ok: true });
    expect(await handle("junk", controller, host)).toMatchObject({ ok: false, error: "unknown request" });
    expect(await handle({ type: "signIn", endpoint: "http://memoar.example.test" }, controller, host)).toMatchObject({ ok: false });
    await handle({ type: "setMasks", masks: { secrets: false, emailAddresses: true, homePaths: true } }, controller, host);
    expect(await controller.settings.masks()).toEqual({ secrets: false, emailAddresses: true, homePaths: true });
    await handle({ type: "connect", service: "claude" }, controller, host);
    await handle({ type: "pause", service: "claude", paused: true }, controller, host);
    await handle({ type: "syncNow", service: "claude" }, controller, host);
    const reply = await handle({ type: "disconnect", service: "claude" }, controller, host);
    expect(reply.status.services[1]).toMatchObject({ connected: false, line: "Off" });
  });

  it("record a failed sign-in for the popup, and sign out", async () => {
    const { controller } = setup();
    await handle({ type: "signIn", endpoint: "" }, controller, backgroundHost(new FakeArchive(() => ({ status: 404 }))));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await controller.settings.signIn())?.error).toBe("This archive does not offer browser sign-in");
    await controller.setAccount(accountA);
    const out = await handle({ type: "signOut" }, controller, backgroundHost(new FakeArchive(() => ({ status: 204 }))));
    expect(out.status.account).toBeNull();
  });
});
