import { describe, expect, it } from "vitest";
import { Controller } from "../src/controller.js";
import { adoptPeer, type DesktopPeer, NativeDesktopPeer, type PeerService, sharedCap } from "../src/desktop-peer.js";
import { handle, type BackgroundHost } from "../src/messages.js";
import { MemoryKv } from "../src/store/kv.js";
import { DEFAULT_MASKS } from "../src/store/settings.js";
import { decodeState, encodeState } from "../src/store/state-store.js";
import { Jitter } from "../src/sync/pacing.js";
import { emptyState } from "../src/sync/state.js";
import { FakeArchive } from "./archive-fake.js";
import { chatgptRoute, FakeClock, FakeTransport, ok } from "./fakes.js";

const account = { endpoint: "https://memoar.example.test/v1", apiKey: "memoar_key", apiKeyId: "k", machineId: "machine-1", machineName: "n", email: null };
const noPeer: DesktopPeer = { service: () => Promise.resolve(null), redaction: () => Promise.resolve(null) };

function setup(peer: DesktopPeer = noPeer, route = chatgptRoute(3, undefined, (request) =>
  request.url.includes("/conversation/c1") ? ok({ mapping: {}, note: "key sk-proj-" + "A1b2C3d4E5f6G7h8I9j0K1l2" }) : undefined)) {
  const kv = new MemoryKv();
  const archive = new FakeArchive();
  const clock = new FakeClock();
  const controller = new Controller({ kv, clock, peer, fetcher: archive.fetch, jitter: new Jitter(5n), transport: () => new FakeTransport(route) });
  return { kv, archive, clock, controller };
}

describe("the controller", () => {
  it("does nothing before sign-in, then syncs a switched-on service and uploads it masked", async () => {
    const { controller, archive } = setup();
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    expect(archive.stored.size).toBe(0);
    await controller.settings.setAccount(account);
    await controller.syncNow("chatgpt");
    expect(archive.stored.size).toBe(3);
    const uploads = [...archive.stored.values()];
    expect(uploads.every((upload) => upload.source === "chatgpt-web")).toBe(true);
    expect(uploads.map((upload) => upload.sourcePath).sort()[0]).toBe("memoar-extension/account-sync/chatgpt/conversations/c0.json");
    const masked = uploads.map((upload) => new TextDecoder().decode(upload.bytes)).find((text) => text.includes("note"));
    expect(masked).toContain("[REDACTED_TOKEN]");
    expect(await controller.outbox.all()).toEqual([]);
    const status = await controller.status();
    expect(status.services[0]).toMatchObject({ id: "chatgpt", connected: true, conversations: 3, waiting: 0 });
    expect(status.masks).toEqual(DEFAULT_MASKS);
  });

  it("runs due passes on the tick and skips paused or off services", async () => {
    const { controller, clock, archive } = setup();
    await controller.settings.setAccount(account);
    await controller.tick();
    expect(archive.stored.size).toBe(0);
    const paused = emptyState();
    paused.connected = true;
    await controller.states.save("chatgpt", paused);
    await controller.setPaused("chatgpt", true);
    await controller.syncNow("chatgpt");
    expect(archive.stored.size).toBe(0);
    await controller.setPaused("chatgpt", false);
    clock.at += 60_000;
    await controller.tick();
    expect(archive.stored.size).toBe(3);
    await controller.disconnect("chatgpt");
    expect((await controller.states.load("chatgpt")).connected).toBe(false);
    await controller.syncNow("gemini");
  });

  it("reads a service again when the person opens a conversation, at most every five minutes", async () => {
    const { controller, clock } = setup();
    await controller.settings.setAccount(account);
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    const before = (await controller.states.load("chatgpt")).lastSyncAt;
    await controller.nudge("https://chatgpt.com/c/c0abcdef-1");
    expect((await controller.states.load("chatgpt")).lastSyncAt).toBe(before);
    clock.at += 6 * 60_000;
    await controller.nudge("https://chatgpt.com/c/c0abcdef-1");
    expect((await controller.states.load("chatgpt")).lastSyncAt).toBe(clock.at);
    await controller.nudge("https://example.test/");
    await controller.nudge("https://claude.ai/chat/x");
  });

  it("checks a signed-out service again once the person is back on the site", async () => {
    const { controller } = setup(noPeer, () => ok({ items: [] }));
    await controller.settings.setAccount(account);
    const state = emptyState();
    state.connected = true;
    state.health = { kind: "needsSignIn" };
    await controller.states.save("chatgpt", state);
    await controller.nudge("https://chatgpt.com/");
    expect((await controller.states.load("chatgpt")).health).toEqual({ kind: "ok" });
  });

  it("skips what the desktop app holds and shares its allowance when a desktop host answers", async () => {
    const peer: DesktopPeer = {
      service: () => Promise.resolve({ connected: true, known: new Map([["c0", "2000"], ["c1", "1999"]]), day: "2027-01-01", fetchedToday: 398 }),
      redaction: () => Promise.resolve({ secrets: false, emailAddresses: true, homePaths: true }),
    };
    const { controller, archive } = setup(peer, chatgptRoute(5));
    await controller.settings.setAccount(account);
    await controller.connect("chatgpt");
    await controller.syncNow("chatgpt");
    expect(archive.stored.size).toBe(2);
    expect((await controller.status()).masksFromDesktop).toBe(true);
  });
});

describe("the desktop peer", () => {
  it("answers null without a host, and reads a version 1 answer", async () => {
    expect(await new NativeDesktopPeer(() => Promise.reject(new Error("host not found"))).service("chatgpt")).toBeNull();
    expect(await new NativeDesktopPeer(() => Promise.resolve(null)).redaction()).toBeNull();
    expect(await new NativeDesktopPeer(() => Promise.resolve({ version: 2, connected: true, known: {} })).service("x")).toBeNull();
    const peer = new NativeDesktopPeer(() => Promise.resolve({ version: 1, connected: true, known: { a: "1", b: 2 }, day: "2027-01-01", fetchedToday: 3, redaction: { secrets: true, emailAddresses: false, homePaths: true } }));
    expect(await peer.service("chatgpt")).toEqual({ connected: true, known: new Map([["a", "1"]]), day: "2027-01-01", fetchedToday: 3 });
    expect(await peer.redaction()).toEqual({ secrets: true, emailAddresses: false, homePaths: true });
  });

  it("adopts known stamps and counts the desktop's fetches today only when connected", () => {
    const peer: PeerService = { connected: true, known: new Map([["a", "1"]]), day: "2027-01-01", fetchedToday: 150 };
    const known = new Map([["a", "0"]]);
    expect(adoptPeer(known, peer)).toBe(1);
    expect(adoptPeer(known, { ...peer, connected: false })).toBe(0);
    expect(sharedCap(400, peer, "2027-01-01")).toBe(250);
    expect(sharedCap(400, peer, "2027-01-02")).toBe(400);
    expect(sharedCap(400, { ...peer, fetchedToday: 900 }, "2027-01-01")).toBe(0);
    expect(sharedCap(400, null, "2027-01-01")).toBe(400);
  });
});

describe("state in storage", () => {
  it("round-trips every field and reads an empty or older record", () => {
    const state = emptyState();
    state.known.set("__proto__", "1");
    state.files.set("f", { file: { id: "f", conversation: "c" }, status: { kind: "fetched" } });
    state.resume = ["c0", 100];
    const back = decodeState(JSON.parse(JSON.stringify(encodeState(state))) as never);
    expect(back.known.get("__proto__")).toBe("1");
    expect(back).toEqual(state);
    expect(decodeState(undefined)).toEqual(emptyState());
    expect(decodeState({ connected: true }).known.size).toBe(0);
  });
});

describe("the popup's requests", () => {
  const host = (archive: FakeArchive): BackgroundHost => ({
    version: "0.6.0",
    machineName: "n",
    signIn: { fetcher: archive.fetch, openTab: () => Promise.resolve(), sleep: () => Promise.resolve(), now: () => 0 },
  });

  it("answer with the status, and with a reason for a bad request", async () => {
    const { controller, archive } = setup();
    expect(await handle({ type: "status" }, controller, host(archive))).toMatchObject({ ok: true });
    expect(await handle("junk", controller, host(archive))).toMatchObject({ ok: false, error: "unknown request" });
    expect(await handle({ type: "signIn", endpoint: "http://memoar.example.test" }, controller, host(archive))).toMatchObject({ ok: false });
    await handle({ type: "setMasks", masks: { secrets: false, emailAddresses: true, homePaths: true } }, controller, host(archive));
    expect(await controller.settings.masks()).toEqual({ secrets: false, emailAddresses: true, homePaths: true });
    await handle({ type: "connect", service: "claude" }, controller, host(archive));
    await handle({ type: "pause", service: "claude", paused: true }, controller, host(archive));
    await handle({ type: "syncNow", service: "claude" }, controller, host(archive));
    const reply = await handle({ type: "disconnect", service: "claude" }, controller, host(archive));
    expect(reply.status.services[1]).toMatchObject({ connected: false, line: "Off" });
  });

  it("record a failed sign-in for the popup, and sign out", async () => {
    const { controller } = setup();
    const archive = new FakeArchive(() => ({ status: 404 }));
    await handle({ type: "signIn", endpoint: "" }, controller, host(archive));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await controller.settings.signIn())?.error).toBe("This archive does not offer browser sign-in");
    await controller.settings.setAccount(account);
    const out = await handle({ type: "signOut" }, controller, host(new FakeArchive(() => ({ status: 204 }))));
    expect(out.status.account).toBeNull();
  });
});
