// The popup view test builds its document with jsdom, loaded inside the test.
import { describe, expect, it } from "vitest";
import { serviceForUrl, serviceById } from "../src/services.js";
import { MemoryKv } from "../src/store/kv.js";
import { fromBase64, Outbox } from "../src/store/outbox.js";
import { StateStore, viewOf } from "../src/store/state-store.js";
import { serviceStatus, statusLine, type Status } from "../src/status.js";
import { OutboxSink } from "../src/sync/outbox-sink.js";
import { escape, patch, render } from "../src/ui/view.js";

const now = Date.UTC(2027, 0, 1, 12);
const at = (ms: number) => new Date(ms).toISOString();

describe("the status line", () => {
  const view = (state: object) => viewOf(JSON.stringify({ connected: true, ...state }));

  it("says where each service stands, in the desktop app's words", () => {
    expect(statusLine(viewOf(""), now)).toBe("Off");
    expect(statusLine(view({ paused: true }), now)).toBe("Paused");
    expect(statusLine(view({ health: { kind: "needsSignIn" } }), now)).toBe("Needs sign-in");
    expect(statusLine(view({ health: { kind: "throttled", until: at(now + 1) } }), now)).toMatch(/slow down/u);
    expect(statusLine(view({ health: { kind: "throttled", until: at(now) } }), now)).toBe("Waiting for the next pass");
    expect(statusLine(view({ health: { kind: "capped" } }), now)).toMatch(/allowance/u);
    expect(statusLine(view({ health: { kind: "failed", message: "boom" } }), now)).toBe("boom");
    expect(statusLine(view({}), now)).toBe("Waiting for the first pass");
    expect(statusLine(view({ lastSyncAt: at(now), listingComplete: true }), now)).toMatch(/^Up to date/u);
    expect(statusLine(view({ lastSyncAt: at(now) }), now)).toMatch(/^Importing history/u);
  });

  it("reads the engine's state: conversations, files and switches", async () => {
    const state = { connected: true, known: { a: "1", b: "2" }, files: { f: { id: "f", conversation: "a", status: { kind: "fetched" } }, g: { id: "g", conversation: "a", status: { kind: "pending" } } } };
    const line = serviceStatus(serviceById("chatgpt")!, viewOf(JSON.stringify(state)), 3, now);
    expect(line).toMatchObject({ conversations: 2, files: { known: 2, fetched: 1 }, waiting: 3, verified: true, origin: "https://chatgpt.com" });
    expect(viewOf("[]").connected).toBe(false);
    const states = new StateStore(new MemoryKv());
    await states.save("claude", JSON.stringify({ connected: true, health: { kind: "needsSignIn" }, known: { x: "1" } }));
    await states.update("claude", { paused: true, clearSignIn: true });
    expect(JSON.parse(await states.load("claude"))).toEqual({ connected: true, paused: true, health: { kind: "ok" }, known: { x: "1" } });
    await states.reset("claude");
    expect(await states.load("claude")).toBe("");
  });

  it("tells which conversation a page shows", () => {
    expect(serviceForUrl("https://chatgpt.com/c/6751a2b0-0c1d-4e5f")?.conversation).toBe("6751a2b0-0c1d-4e5f");
    expect(serviceForUrl("https://chatgpt.com/g/g-abc/c/6751a2b0-0c1d")?.conversation).toBe("6751a2b0-0c1d");
    expect(serviceForUrl("https://claude.ai/chat/0f0e0d0c-0b0a-4908-8706-050403020100")?.conversation).toBe("0f0e0d0c-0b0a-4908-8706-050403020100");
    expect(serviceForUrl("https://claude.ai/new")?.conversation).toBeNull();
    expect(serviceForUrl("https://example.test/c/1")).toBeNull();
    expect(serviceForUrl("not a url")).toBeNull();
  });
});

describe("the popup view", () => {
  const signedOut: Status = { account: null, signIn: null, masks: { secrets: true, emailAddresses: false, homePaths: false }, services: [] };

  it("escapes everything from outside", () => {
    expect(escape(`<a href="x">'&`)).toBe("&#60;a href=&#34;x&#34;&#62;&#39;&#38;");
    const html = render({ ...signedOut, signIn: { endpoint: "e", userCode: "BCDF-GHJK", verificationUri: "u", error: "<b>no</b>" } }, "<i>bad</i>");
    expect(html).toContain("BCDF-GHJK");
    expect(html).not.toContain("<b>no</b>");
    expect(html).not.toContain("<i>bad</i>");
  });

  it("keeps a half-typed self-hosted address, its choice and its focus across refreshes", async () => {
    const { JSDOM } = await import("jsdom");
    const { document } = new JSDOM('<main id="app"></main>').window;
    const root = document.getElementById("app")!;
    patch(root, signedOut);
    const field = root.querySelector<HTMLInputElement>('input[name="endpoint"]')!;
    root.querySelector<HTMLInputElement>('input[value="self"]')!.checked = true;
    field.value = "https://memoar.exa";
    field.focus();
    const chatgpt = serviceStatus(serviceById("chatgpt")!, viewOf(""), 0, now);
    patch(root, { ...signedOut, services: [chatgpt] });
    patch(root, { ...signedOut, services: [{ ...chatgpt, line: "changed" }] });
    expect(root.querySelector('input[name="endpoint"]')).toBe(field);
    expect(field.value).toBe("https://memoar.exa");
    patch(root, { ...signedOut, signIn: { endpoint: "e", userCode: "BCDF-GHJK", verificationUri: "u", error: null } });
    const replaced = root.querySelector<HTMLInputElement>('input[name="endpoint"]')!;
    expect(replaced).not.toBe(field);
    expect(replaced.value).toBe("https://memoar.exa");
    expect(root.querySelector<HTMLInputElement>('input[value="self"]')!.checked).toBe(true);
    expect(document.activeElement).toBe(replaced);
    expect(root.querySelectorAll("section")).toHaveLength(4);
  }, 120_000);

  it("offers switches, sign-in to a service, and sign-out", () => {
    const line = serviceStatus(serviceById("claude")!, viewOf(JSON.stringify({ connected: true, health: { kind: "needsSignIn" } })), 0, now);
    const html = render({ ...signedOut, account: { endpoint: "https://m.test/v1", email: null, machineName: "n" }, services: [line, { ...line, verified: false, paused: true }] });
    expect(html).toContain('data-action="signOut"');
    expect(html).toContain("Sign in to Claude");
    expect(html).toContain("Resume");
    expect(html).toContain("unverified");
    expect(render({ ...signedOut, services: [serviceStatus(serviceById("chatgpt")!, viewOf(""), 0, now)] })).toMatch(/data-action="connect"[^>]*disabled/u);
  });
});

describe("the outbox sink", () => {
  it("masks conversations and text files with the engine's rules, and keeps a file's type and name", async () => {
    const outbox = new Outbox(new MemoryKv());
    const sink = new OutboxSink(serviceById("chatgpt")!, outbox, { secrets: false, emailAddresses: true, homePaths: false }, () => now);
    const text = new TextEncoder().encode("mail gina@example.test");
    await sink.store({ id: "c/1", updated: "1" }, text);
    await sink.storeFile({ id: "file-1", conversation: "c", name: "notes.txt" }, text, "text/plain");
    await sink.storeFile({ id: "file-2", conversation: "c" }, text, null);
    const [conversation, first, second] = (await outbox.all()).sort((a, b) => a.source.length - b.source.length || a.sourcePath.localeCompare(b.sourcePath));
    expect(conversation).toMatchObject({ source: "chatgpt-web", sourcePath: "memoar-extension/account-sync/chatgpt/conversations/c_1.json", maskable: true, masks: { emailAddresses: true } });
    expect(first).toMatchObject({ source: "chatgpt-web-file", contentType: "text/plain", fileName: "notes.txt", modifiedAt: "2027-01-01T12:00:00.000Z" });
    expect(new TextDecoder().decode(fromBase64(first!.body))).toBe("mail [REDACTED_EMAIL]");
    expect(second).toMatchObject({ maskable: false });
    expect(new TextDecoder().decode(fromBase64(second!.body))).toBe("mail gina@example.test");
  });

  it("replaces a revision still waiting, and keeps a newer one when an older is acknowledged", async () => {
    const outbox = new Outbox(new MemoryKv());
    const entry = { source: "s", sourcePath: "p", sha256: "a", size: 1, modifiedAt: "t", body: "", masks: { secrets: true, emailAddresses: false, homePaths: false }, maskable: true };
    await outbox.put(entry);
    const [old] = await outbox.all();
    await outbox.put({ ...entry, sha256: "b" });
    await outbox.acknowledge([old!]);
    await outbox.failed(old!, now);
    expect((await outbox.all()).map((kept) => [kept.sha256, kept.attempts])).toEqual([["b", 0]]);
  });
});
