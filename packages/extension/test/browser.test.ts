/**
 * What differs between the Chromium and Firefox builds: the manifest, the
 * API namespace, storage, the request path for provider fetches, and the
 * permission request order.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHROMIUM_MIN, FIREFOX_MIN, GECKO_ID, manifest } from "../src/manifest.js";
import { ext, family } from "../src/platform.js";
import { ExtensionKv, MemoryKv } from "../src/store/kv.js";
import { pageRequest, type PageRequestSpec } from "../src/transport/page-request.js";
import { type FetchRequest, SessionTransport, tabRunner } from "../src/transport/tab-transport.js";
import { originsFor, request } from "../src/ui/permissions.js";
import type { Ext } from "../src/platform.js";

describe("the manifests", () => {
  it("give Chromium a module service worker and Firefox an event page with an add-on id", () => {
    const chromium = manifest("chromium", "0.6.0");
    const firefox = manifest("firefox", "0.6.0");
    expect(chromium.background).toEqual({ service_worker: "background.js", type: "module" });
    expect(chromium.minimum_chrome_version).toBe(CHROMIUM_MIN);
    expect(chromium.browser_specific_settings).toBeUndefined();
    expect(firefox.background).toEqual({ scripts: ["background.js"] });
    expect(firefox.browser_specific_settings).toEqual({ gecko: { id: GECKO_ID, strict_min_version: FIREFOX_MIN } });
    for (const built of [chromium, firefox]) {
      expect(built).toMatchObject({ manifest_version: 3, version: "0.6.0", host_permissions: ["https://api.memoar.dev/*"] });
      expect(built.content_security_policy).toEqual({ extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" });
      expect(built.optional_permissions).toBeUndefined();
      expect(built.permissions).toEqual(["storage", "unlimitedStorage", "alarms", "scripting"]);
      // No chat service is reachable until the person switches it on.
      expect(JSON.stringify(built.host_permissions)).not.toMatch(/chatgpt|claude/u);
    }
  });
});

describe("the API namespace", () => {
  it("prefers Firefox's browser, else chrome, and knows the family from the URL", () => {
    const browser = { name: "browser" };
    const chrome = { name: "chrome" };
    expect(ext({ browser, chrome })).toBe(browser);
    expect(ext({ chrome })).toBe(chrome);
    expect(() => ext({})).toThrow(/no WebExtension API/u);
    expect(family("moz-extension://abc/")).toBe("firefox");
    expect(family("chrome-extension://abc/")).toBe("chromium");
  });
});

describe("storage", () => {
  function area(withGetKeys: boolean) {
    const data: Record<string, unknown> = {};
    return {
      data,
      get: (key: string | null) => Promise.resolve(key === null ? { ...data } : { [key]: data[key] }),
      set: (items: Record<string, unknown>) => { Object.assign(data, items); return Promise.resolve(); },
      remove: (keys: string[]) => { for (const key of keys) delete data[key]; return Promise.resolve(); },
      ...(withGetKeys ? { getKeys: () => Promise.resolve(Object.keys(data)) } : {}),
    };
  }

  it.each([["Chromium with getKeys", true], ["Firefox without it", false]])("lists keys by prefix in %s", async (_name, withGetKeys) => {
    const backing = area(withGetKeys);
    const kv = new ExtensionKv(backing as never);
    await kv.set("outbox:a", 1);
    await kv.set("state:b", { x: 1 });
    expect(await kv.keys("outbox:")).toEqual(["outbox:a"]);
    expect(await kv.get("state:b")).toEqual({ x: 1 });
    await kv.remove(["outbox:a"]);
    await kv.remove([]);
    expect(await kv.get("outbox:a")).toBeUndefined();
  });

  it("copies values in memory, as storage serializes them", async () => {
    const kv = new MemoryKv();
    const value = { a: [1] };
    await kv.set("k", value);
    value.a.push(2);
    expect(await kv.get("k")).toEqual({ a: [1] });
  });
});

const spec = (extra: Partial<PageRequestSpec> = {}): PageRequestSpec => ({ url: "https://chatgpt.com/backend-api/x", origin: "https://chatgpt.com", method: "GET", body: null, contentType: null, headers: null, binary: false, anonymous: false, ...extra });
const fetchRequest = (extra: Partial<FetchRequest> = {}): FetchRequest => ({ url: "https://claude.ai/api/organizations", method: "GET", body: null, contentType: null, headers: null, form: false, binary: false, anonymous: false, ...extra });

describe("the in-page request", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as { __memoarChatgpt?: unknown }).__memoarChatgpt;
  });

  it("reads the ChatGPT token in the page, keeps it there, and sends cookies", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url) => Promise.resolve(url.endsWith("/api/auth/session")
      ? Response.json({ accessToken: "tok" })
      : new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", fetch);
    await pageRequest(spec({ headers: "chatgpt-bearer" }));
    await pageRequest(spec({ headers: "chatgpt-bearer" }));
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/api/auth/session"))).toHaveLength(1);
    const init = fetch.mock.calls[1]?.[1];
    expect(init).toMatchObject({ credentials: "include", headers: { Accept: "application/json", Authorization: "Bearer tok" } });
  });

  it("answers 401 for a session without a token, and passes a failed session through", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json(null)));
    expect((await pageRequest(spec({ headers: "chatgpt-bearer" }))).status).toBe(401);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 429, headers: { "retry-after": "30" } })));
    expect(await pageRequest(spec({ headers: "chatgpt-bearer" }))).toEqual({ status: 429, body: "", retryAfter: 30, contentType: null });
  });

  it("reads Retry-After as seconds or a date, and bytes as base64 without cookies for a signed link", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 429, headers: { "retry-after": "Fri, 01 Jan 2027 00:01:00 GMT", date: "Fri, 01 Jan 2027 00:00:00 GMT" } })));
    expect((await pageRequest(spec())).retryAfter).toBe(60);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 429, headers: { "retry-after": "0" } })));
    expect((await pageRequest(spec())).retryAfter).toBeNull();
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response(new Uint8Array([0x89, 0x50]), { headers: { "content-type": "image/png" } })));
    vi.stubGlobal("fetch", fetch);
    expect(await pageRequest(spec({ binary: true, anonymous: true }))).toEqual({ status: 200, body: btoa("\x89\x50"), retryAfter: null, contentType: "image/png" });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit", headers: { Accept: "*/*" } });
  });

  it("sends a POST body with its content type", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetch);
    await pageRequest(spec({ method: "POST", body: "a=1", contentType: "application/x-www-form-urlencoded" }));
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: "a=1", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  });

  it("answers status 0 when the request never left", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("blocked")));
    expect((await pageRequest(spec())).status).toBe(0);
  });
});

describe("where a provider request runs", () => {
  const answer = { status: 200, body: "{}", retryAfter: null, contentType: null };

  it("runs in an open tab of the service, in the worker when none can take it, and a signed link always in the worker", async () => {
    const executeScript = vi.fn<(details: unknown) => Promise<unknown>>(() => Promise.resolve([{ result: answer }]));
    const api = { tabs: { query: vi.fn(() => Promise.resolve([{ id: undefined }, { id: 7 }])) }, scripting: { executeScript } } as unknown as Ext;
    const worker = vi.fn(() => Promise.resolve({ ...answer, body: "worker" }));
    const transport = new SessionTransport("https://claude.ai", tabRunner("https://claude.ai", api, worker), worker);
    expect((await transport.send(fetchRequest())).body).toBe("{}");
    expect(executeScript.mock.calls[0]?.[0]).toMatchObject({ target: { tabId: 7 }, args: [{ url: "https://claude.ai/api/organizations", origin: "https://claude.ai" }] });
    expect((await transport.send(fetchRequest({ url: "https://files.example.test/x", anonymous: true, binary: true }))).body).toBe("worker");
    // What no script here can compute is answered as a request that never left.
    expect((await transport.send(fetchRequest({ headers: "unknown" }))).status).toBe(0);
    expect((await transport.send(fetchRequest({ form: true }))).status).toBe(0);
    const failing = { tabs: { query: () => Promise.resolve([{ id: 1 }]) }, scripting: { executeScript: () => Promise.reject(new Error("navigated")) } } as unknown as Ext;
    expect((await tabRunner("https://claude.ai", failing, worker)(spec())).body).toBe("worker");
    const none = { tabs: { query: () => Promise.resolve([]) }, scripting: { executeScript } } as unknown as Ext;
    expect((await tabRunner("https://claude.ai", none, worker)(spec())).body).toBe("worker");
  });
});

describe("host permissions", () => {
  it("ask for the service's origin, or the archive's, inside the click", async () => {
    expect(originsFor({ origin: "https://chatgpt.com" })).toEqual(["https://chatgpt.com/*"]);
    expect(originsFor({ endpoint: "" })).toEqual(["https://api.memoar.dev/*"]);
    expect(originsFor({ endpoint: "https://memoar.example.test" })).toEqual(["https://memoar.example.test/*"]);
    expect(originsFor({})).toEqual([]);
    const permissions = { request: vi.fn(() => Promise.resolve(true)) };
    expect(await request({ permissions } as unknown as Ext, [])).toBe(true);
    expect(permissions.request).not.toHaveBeenCalled();
    // Called synchronously: Firefox grants only inside the user's click.
    const pending = request({ permissions } as unknown as Ext, ["https://chatgpt.com/*"]);
    expect(permissions.request).toHaveBeenCalledWith({ origins: ["https://chatgpt.com/*"] });
    expect(await pending).toBe(true);
  });
});
