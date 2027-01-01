import { describe, expect, it } from "vitest";
import { chatgpt, nextOffset } from "../src/services/chatgpt.js";
import { claude, listed, organization } from "../src/services/claude.js";
import { checked, describe as describeError, encode, pathOf, sendJson, stamp, SyncError, textField } from "../src/services/http.js";
import { originPattern, serviceById, serviceForUrl, SERVICES } from "../src/services/registry.js";
import { chatgptRoute, FakeTransport, ok, status } from "./fakes.js";

const account = { scope: "org-1" };

describe("the services", () => {
  it("keep the desktop app's ids, sources and verified flags", () => {
    expect(SERVICES.map((service) => [service.info.id, service.info.source, service.info.fileSource, service.info.verified])).toEqual([
      ["chatgpt", "chatgpt-web", "chatgpt-web-file", true],
      ["claude", "claude-web", "claude-web-file", true],
    ]);
    expect(serviceById("claude")?.info.name).toBe("Claude");
    expect(serviceById("gemini")).toBeUndefined();
    expect(originPattern(chatgpt)).toBe("https://chatgpt.com/*");
  });

  it("tell which conversation a page shows", () => {
    expect(serviceForUrl("https://chatgpt.com/c/6751a2b0-0c1d-4e5f")).toEqual({ service: chatgpt, conversation: "6751a2b0-0c1d-4e5f" });
    expect(serviceForUrl("https://chatgpt.com/g/g-abc/c/6751a2b0-0c1d")?.conversation).toBe("6751a2b0-0c1d");
    expect(serviceForUrl("https://chatgpt.com/")?.conversation).toBeNull();
    expect(serviceForUrl("https://claude.ai/chat/0f0e0d0c-0b0a-4908-8706-050403020100")?.conversation).toBe("0f0e0d0c-0b0a-4908-8706-050403020100");
    expect(serviceForUrl("https://claude.ai/new")?.conversation).toBeNull();
    expect(serviceForUrl("https://example.test/c/1")).toBeNull();
    expect(serviceForUrl("not a url")).toBeNull();
  });
});

describe("ChatGPT", () => {
  it("pages until the total is reached", () => {
    expect(nextOffset({ total: 250 }, 0, 100)).toBe("100");
    expect(nextOffset({ total: 250 }, 200, 50)).toBeNull();
    expect(nextOffset({}, 0, 100)).toBe("100");
    expect(nextOffset({}, 100, 7)).toBeNull();
    expect(nextOffset({ total: 9 }, 0, 0)).toBeNull();
  });

  it("lists with the bearer header kind and reads stamps as the desktop prints them", async () => {
    const transport = new FakeTransport(chatgptRoute(120, (index) => 1735689600.5 - index));
    await chatgpt.account(transport);
    const page = await chatgpt.list(transport, account, null);
    expect(page.items[0]).toEqual({ id: "c0", updated: "1735689600.5", created: "1000" });
    expect(page.next).toBe("100");
    expect((await chatgpt.list(transport, account, "100")).next).toBeNull();
    expect((await chatgpt.list(transport, account, "junk")).items[0]?.id).toBe("c0");
    expect(transport.sent.every((request) => request.headers === "chatgpt-bearer")).toBe(true);
    expect(transport.paths()[0]).toBe("/backend-api/conversations?offset=0&limit=1&order=updated");
  });

  it("fetches a conversation unchanged and refuses one without a mapping", async () => {
    const body = '{"mapping":{},"title":"naïve 日本"}';
    const transport = new FakeTransport((request) => (request.url.endsWith("/conversation/a%2Fb") ? ok(body) : ok({ detail: 1 })));
    expect(await chatgpt.fetch(transport, account, { id: "a/b", updated: "1" })).toBe(body);
    await expect(chatgpt.fetch(transport, account, { id: "x", updated: "1" })).rejects.toMatchObject({ kind: "shape" });
    const broken = new FakeTransport(() => ok("not json"));
    await expect(chatgpt.fetch(broken, account, { id: "x", updated: "1" })).rejects.toMatchObject({ kind: "shape" });
  });

  it("rejects a list of an unknown shape", async () => {
    await expect(chatgpt.account(new FakeTransport(() => ok({ data: [] })))).rejects.toMatchObject({ kind: "shape" });
    await expect(chatgpt.list(new FakeTransport(() => ok({ items: [{ id: "a" }] })), account, null)).rejects.toMatchObject({ kind: "shape" });
    await expect(chatgpt.list(new FakeTransport(() => ok({ items: [{ update_time: 1 }] })), account, null)).rejects.toMatchObject({ kind: "shape" });
  });
});

describe("Claude", () => {
  it("reads chats from the organization that can chat", () => {
    expect(organization([{ uuid: "api-only", capabilities: ["api"] }, { uuid: "chats", capabilities: ["chat", "claude_pro"] }])).toBe("chats");
    expect(organization([{ uuid: "only" }])).toBe("only");
    expect(() => organization([])).toThrow(SyncError);
    expect(() => organization({})).toThrow(/not a list/u);
  });

  it("takes the list bare or wrapped", () => {
    expect(listed([1])).toHaveLength(1);
    expect(listed({ data: [1, 2] })).toHaveLength(2);
    expect(() => listed({ items: [] })).toThrow(SyncError);
  });

  it("reads a 403 on the organization list as signed out", async () => {
    await expect(claude.account(new FakeTransport(() => status(403)))).rejects.toMatchObject({ kind: "signed-out" });
    await expect(claude.account(new FakeTransport(() => status(500)))).rejects.toMatchObject({ kind: "unavailable" });
    await expect(claude.account(new FakeTransport(() => ok("<html>")))).rejects.toMatchObject({ kind: "shape" });
    expect(await claude.account(new FakeTransport(() => ok([{ uuid: "o" }])))).toEqual({ scope: "o" });
  });

  it("lists fifty at a time and fetches every branch", async () => {
    const items = Array.from({ length: 50 }, (_, at) => ({ uuid: `u${at}`, updated_at: `2026-12-${String(at % 28 + 1).padStart(2, "0")}`, created_at: "2026-01-01" }));
    const transport = new FakeTransport((request) => (request.url.includes("/chat_conversations?") ? ok(items) : ok({ chat_messages: [] })));
    const page = await claude.list(transport, account, null);
    expect(page.next).toBe("50");
    expect(page.items[0]).toEqual({ id: "u0", updated: "2026-12-01", created: "2026-01-01" });
    await claude.fetch(transport, account, { id: "u0", updated: "x" });
    expect(transport.sent[1]?.url).toBe("https://claude.ai/api/organizations/org-1/chat_conversations/u0?tree=True&rendering_mode=messages&render_all_tools=true");
    await expect(claude.fetch(new FakeTransport(() => ok({})), account, { id: "u", updated: "x" })).rejects.toMatchObject({ kind: "shape" });
    await expect(claude.fetch(new FakeTransport(() => ok("{")), account, { id: "u", updated: "x" })).rejects.toMatchObject({ kind: "shape" });
    await expect(claude.list(new FakeTransport(() => ok([{ uuid: "a" }])), account, "2")).rejects.toMatchObject({ kind: "shape" });
  });
});

describe("the shared HTTP rules", () => {
  it("map statuses as the desktop app does", () => {
    expect(checked(status(204)).status).toBe(204);
    expect(() => checked(status(401))).toThrow(expect.objectContaining({ kind: "signed-out" }) as Error);
    expect(() => checked(status(429, 30))).toThrow(expect.objectContaining({ kind: "throttled", retryAfter: 30 }) as Error);
    expect(() => checked(status(403))).toThrow(expect.objectContaining({ kind: "throttled" }) as Error);
    expect(() => checked(status(0))).toThrow(expect.objectContaining({ kind: "unavailable" }) as Error);
    expect(() => checked(status(404))).toThrow(expect.objectContaining({ kind: "http", status: 404 }) as Error);
  });

  it("describes errors without any body", () => {
    expect(describeError(SyncError.signedOut())).toBe("Signed out");
    expect(describeError(SyncError.throttled(null))).toMatch(/slow down/u);
    expect(describeError(SyncError.unavailable("x"))).toBe("Could not reach the service: x");
    expect(describeError(SyncError.shape("y"))).toMatch(/\(y\)/u);
    expect(describeError(SyncError.http(418))).toBe("The service answered HTTP 418");
    expect(describeError(SyncError.store("z"))).toBe("Could not keep a conversation: z");
    expect(SyncError.http(404).skipsOne && SyncError.shape("").skipsOne && !SyncError.signedOut().skipsOne).toBe(true);
  });

  it("reads JSON or names the path without its query", async () => {
    await expect(sendJson(new FakeTransport(() => ok("<")), { url: "https://a.test/p/q?id=secret" })).rejects.toThrow("/p/q did not answer with JSON");
    await expect(sendJson(new FakeTransport(() => undefined), { url: "https://a.test/" })).rejects.toMatchObject({ kind: "unavailable" });
    expect(pathOf("https://a.test")).toBe("/");
    expect(pathOf("no-scheme/x?y")).toBe("/x");
  });

  it("encodes and reads fields as the desktop app does", () => {
    expect(encode("a b/ü~")).toBe("a%20b%2F%C3%BC~");
    expect(stamp(5)).toBe("5");
    expect(stamp(1.25)).toBe("1.25");
    expect(stamp("s")).toBe("s");
    expect(stamp(null)).toBeUndefined();
    expect(() => textField({ id: 1 }, "id", "a thing")).toThrow("a thing has no `id`");
  });
});
