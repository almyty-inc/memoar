import { describe, expect, it } from "vitest";
import { chatgpt } from "../src/services/chatgpt.js";
import { claude } from "../src/services/claude.js";
import { serviceStatus, statusLine, type Status } from "../src/status.js";
import { MemoryKv } from "../src/store/kv.js";
import { fromBase64, Outbox } from "../src/store/outbox.js";
import { StateStore } from "../src/store/state-store.js";
import { inventoryChanges } from "../src/sync/changes.js";
import { downloadFiles, MAX_FILE_BYTES, registerFiles } from "../src/sync/file-pass.js";
import { OutboxSink } from "../src/sync/outbox-sink.js";
import { DEFAULT_LIMITS } from "../src/sync/pacing.js";
import { emptyState } from "../src/sync/state.js";
import { escape, render } from "../src/ui/view.js";
import { FakeTransport, MemorySink, ok, status } from "./fakes.js";

const now = Date.UTC(2027, 0, 1, 12);

describe("the status line", () => {
  it("says where each service stands, in the desktop app's words", () => {
    const on = { ...emptyState(), connected: true };
    expect(statusLine(emptyState(), now)).toBe("Off");
    expect(statusLine({ ...on, paused: true }, now)).toBe("Paused");
    expect(statusLine({ ...on, health: { kind: "needsSignIn" } }, now)).toBe("Needs sign-in");
    expect(statusLine({ ...on, health: { kind: "throttled", until: now + 1 } }, now)).toMatch(/slow down/u);
    expect(statusLine({ ...on, health: { kind: "throttled", until: now } }, now)).toBe("Waiting for the next pass");
    expect(statusLine({ ...on, health: { kind: "capped" } }, now)).toMatch(/allowance/u);
    expect(statusLine({ ...on, health: { kind: "failed", message: "boom" } }, now)).toBe("boom");
    expect(statusLine(on, now)).toBe("Waiting for the first pass");
    expect(statusLine({ ...on, lastSyncAt: now, backfilled: true }, now)).toMatch(/^Up to date/u);
    expect(statusLine({ ...on, lastSyncAt: now }, now)).toMatch(/^Importing history/u);
  });

  it("counts files and uploads waiting per service", () => {
    const state = { ...emptyState(), connected: true };
    state.files.set("a", { file: { id: "a", conversation: "c" }, status: { kind: "fetched" } });
    state.files.set("b", { file: { id: "b", conversation: "c" }, status: { kind: "pending" } });
    const line = serviceStatus(chatgpt, state, new Map([["chatgpt-web", { waiting: 2 }], ["chatgpt-web-file", { waiting: 1 }]]), now);
    expect(line).toMatchObject({ files: { known: 2, fetched: 1 }, waiting: 3, verified: true });
  });
});

describe("the popup view", () => {
  const base: Status = { account: null, signIn: null, masks: { secrets: true, emailAddresses: false, homePaths: false }, masksFromDesktop: false, services: [] };
  const line = serviceStatus(claude, { ...emptyState(), connected: true, health: { kind: "needsSignIn" } }, new Map(), now);

  it("escapes everything from outside", () => {
    expect(escape(`<a href="x">'&`)).toBe("&#60;a href=&#34;x&#34;&#62;&#39;&#38;");
    const html = render({ ...base, signIn: { endpoint: "e", userCode: "BCDF-GHJK", verificationUri: "u", error: "<b>no</b>" } });
    expect(html).toContain("BCDF-GHJK");
    expect(html).toContain("&#60;b&#62;no");
    expect(html).not.toContain("<b>no</b>");
  });

  it("offers sign-in, switches, and the masks", () => {
    const signedOut = render({ ...base, services: [serviceStatus(chatgpt, emptyState(), new Map(), now)] });
    expect(signedOut).toContain('data-action="signIn"');
    expect(signedOut).toMatch(/data-action="connect"[^>]*disabled/u);
    const signedIn = render({ ...base, account: { endpoint: "https://m.test/v1", email: null, machineName: "n" }, masksFromDesktop: true, services: [line, { ...line, verified: false, paused: true }] });
    expect(signedIn).toContain('data-action="signOut"');
    expect(signedIn).toContain("Sign in to Claude");
    expect(signedIn).toContain("Resume");
    expect(signedIn).toContain("unverified");
    expect(signedIn).toContain("Set in the memoar desktop app");
  });
});

describe("the outbox sink", () => {
  it("masks text files only, and keeps a file's type and name", async () => {
    const kv = new MemoryKv();
    const outbox = new Outbox(kv);
    const sink = new OutboxSink("chatgpt", outbox, new StateStore(kv), { secrets: false, emailAddresses: true, homePaths: false }, () => now);
    const text = new TextEncoder().encode("mail gina@example.test");
    await sink.storeFile(chatgpt.info, { file: { id: "file-1", conversation: "c", name: "notes.txt" }, bytes: text, contentType: "text/plain" });
    await sink.storeFile(chatgpt.info, { file: { id: "file-2", conversation: "c" }, bytes: text, contentType: null });
    const [first, second] = await outbox.all();
    expect(first).toMatchObject({ source: "chatgpt-web-file", sourcePath: "memoar-extension/account-sync/chatgpt/files/file-1", contentType: "text/plain", fileName: "notes.txt", modifiedAt: "2027-01-01T12:00:00.000Z" });
    expect(new TextDecoder().decode(fromBase64(first!.body))).toBe("mail [REDACTED_EMAIL]");
    expect(new TextDecoder().decode(fromBase64(second!.body))).toBe("mail gina@example.test");
    expect(await sink.stored()).toBeNull();
    await sink.checkpoint(emptyState());
    const broken = new OutboxSink("x", outbox, { save: () => Promise.reject(new Error("full")) } as unknown as StateStore, { secrets: false, emailAddresses: false, homePaths: false });
    await broken.checkpoint(emptyState());
  });

  it("replaces a revision still waiting and keeps a newer one when an older is acknowledged", async () => {
    const outbox = new Outbox(new MemoryKv());
    const entry = { source: "s", sourcePath: "p", sha256: "a", size: 1, modifiedAt: "t", body: "" };
    await outbox.put(entry);
    const [old] = await outbox.all();
    await outbox.put({ ...entry, sha256: "b" });
    await outbox.acknowledge([old!]);
    await outbox.failed(old!, now);
    expect((await outbox.all()).map((kept) => [kept.sha256, kept.attempts])).toEqual([["b", 0]]);
  });
});

describe("the inventory and the file pass", () => {
  it("reuses a cached inventory while the head of the list is unchanged", async () => {
    const page = [{ uuid: "a", updated_at: "2", created_at: "1" }];
    const transport = new FakeTransport(() => ok(page));
    const state = emptyState();
    state.known.set("a", "2");
    await inventoryChanges(claude, transport, state, { scope: "o" }, DEFAULT_LIMITS);
    expect(state.inventory?.items).toHaveLength(1);
    const again = await inventoryChanges(claude, transport, state, { scope: "o" }, DEFAULT_LIMITS);
    expect(again).toEqual({ changed: [], complete: true });
  });

  it("records too-large files, stops on a pause, and lists attachments of stored conversations", async () => {
    const state = emptyState();
    state.known.set("c1", "1");
    const sink = new MemorySink();
    sink.conversations.set("c1", JSON.stringify({ chat_messages: [{ files_v2: [{ file_uuid: "big", size_bytes: MAX_FILE_BYTES + 1, original_asset: { url: "/api/a" } }, { file_uuid: "f2", original_asset: { url: "/api/b" } }, { file_uuid: "f3", original_asset: { url: "/api/c" } }] }] }));
    registerFiles(claude, state, "bad", "not json");
    const transport = new FakeTransport(() => status(503));
    const kept = await downloadFiles(claude, transport, state, sink, { account: { scope: "o" }, budget: { slot: now, period: 1, count: 5 } }, now);
    expect(kept).toBe(0);
    expect(state.files.get("big")?.status).toMatchObject({ kind: "notFetched" });
    expect(state.files.get("f2")?.status).toMatchObject({ kind: "failed", tries: 1 });
    expect(state.files.get("f3")?.status).toEqual({ kind: "pending" });
    expect(transport.sent).toHaveLength(1);
    state.preferredFile = "f3";
    await downloadFiles(claude, new FakeTransport(() => status(401)), state, sink, { account: { scope: "o" }, budget: { slot: now, period: 1, count: 5 } }, now)
      .catch((error: unknown) => expect(error).toMatchObject({ kind: "signed-out" }));
    expect(await downloadFiles(chatgpt, transport, state, sink, { account: { scope: "" }, budget: { slot: now, period: 1, count: 1 } }, now)).toBe(0);
  });
});
