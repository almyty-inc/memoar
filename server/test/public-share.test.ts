import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore, ArchivedSession } from "../src/archive-store.js";
import { ARCHIVE_STORE } from "../src/tokens.js";
import { TEST_SESSION } from "./fixtures/archive.js";
import { arr, startTestApi, str, type TestApi } from "./helpers/http-app.js";

/** Joined at run time, so no file in the repository holds a key. */
const SECRET = ["ghp", "Q8zT4lM2vZ7rN3kP9xW6yC1dH5fJ0gL2sA8e"].join("_");
const SESSION_ID = "0191cafe-0000-7000-8000-00000000f501";
const id = (n: number) => `0191cafe-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

function session(ownerId: string): ArchivedSession {
  return {
    ...structuredClone(TEST_SESSION),
    id: SESSION_ID,
    title: "Fix the flaky upload test",
    workspace: { path: "/Users/someone/clients/acme-api", branch: "main" },
    visibility: { scope: "private", ownerId },
    turns: [
      { id: id(1), ordinal: 0, parentId: null, role: "user", createdAt: "2026-12-01T09:00:00.000Z",
        blocks: [{ id: id(2), kind: "text", text: `the token is ${SECRET}, please fix the upload test` }] },
      { id: id(3), ordinal: 1, parentId: id(1), role: "assistant", createdAt: "2026-12-01T09:01:00.000Z",
        blocks: [
          { id: id(4), kind: "thinking", text: "private reasoning" },
          { id: id(5), kind: "tool_call", name: "Bash", text: "npm test", data: { command: "npm test" } },
          { id: id(6), kind: "tool_result", name: "Bash", text: "1 failing" },
          { id: id(7), kind: "system", text: "injected context from the environment" },
          { id: id(8), kind: "text", text: "Fixed by awaiting the upload." },
        ] },
      { id: id(9), ordinal: 2, parentId: id(3), role: "user", createdAt: "2026-12-01T09:02:00.000Z",
        blocks: [{ id: id(10), kind: "text", text: "a turn the owner hides" }] },
    ],
  };
}

describe("public session pages", () => {
  let api: TestApi;
  const read = (slug: string) => api.request("GET", `/public/sessions/${slug}`, { token: null });
  const review = async () => str((await api.request("POST", `/sessions/${SESSION_ID}/redaction-reviews`)).body, "id");
  const publish = async (extra: Record<string, unknown> = {}) => {
    const response = await api.request("POST", "/sharing/public", { body: { sessionId: SESSION_ID, redactionReviewId: await review(), ...extra } });
    expect(response.status).toBe(201);
    return { id: str(response.body, "id"), slug: str(response.body, "slug") };
  };

  beforeAll(async () => {
    api = await startTestApi();
    expect((await api.request("PUT", "/settings", { body: { redaction: { secretScan: true } } })).status).toBe(200);
    await api.app.get<ArchiveStore>(ARCHIVE_STORE).saveSession(api.context, session(api.context.userId));
  });
  afterAll(async () => { await api.close(); });

  it("keeps the owner's endpoints behind sign-in and opens only the read", async () => {
    expect((await api.request("GET", "/sharing/public", { token: null })).status).toBe(401);
    expect((await api.request("POST", "/sharing/public/preview", { token: null, body: { sessionId: SESSION_ID } })).status).toBe(401);
    const { slug } = await publish();
    const page = await read(slug);
    expect(page.status).toBe(200);
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("serves the masked page with thinking and plumbing left out", async () => {
    const { slug } = await publish();
    const page = await read(slug);
    const text = JSON.stringify(page.body);
    expect(text).not.toContain(SECRET);
    expect(text).toContain("[REDACTED");
    expect(text).not.toContain("private reasoning");
    expect(text).not.toContain("injected context");
    expect(text).not.toContain("someone");
    expect(text).not.toContain(api.context.tenantId);
    expect(page.body.project).toBe("acme-api");
    expect(page.body.agent).toBe("codex");
  });

  it("leaves out the turns and outputs the owner hid", async () => {
    const { slug } = await publish({ hideToolOutputs: true, hiddenTurnIds: [id(9)], hideThinking: false });
    const text = JSON.stringify((await read(slug)).body);
    expect(text).not.toContain("1 failing");
    expect(text).not.toContain("a turn the owner hides");
    expect(text).toContain("private reasoning");
  });

  it("previews exactly what it would publish", async () => {
    const preview = await api.request("POST", "/sharing/public/preview", { body: { sessionId: SESSION_ID, hiddenBlockIds: [id(8)] } });
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.body)).not.toContain("Fixed by awaiting");
    expect(JSON.stringify(preview.body)).not.toContain(SECRET);
  });

  it("refuses to publish without a current review", async () => {
    const response = await api.request("POST", "/sharing/public", { body: { sessionId: SESSION_ID, redactionReviewId: id(99) } });
    expect(response.status).toBe(409);
  });

  it("keeps the snapshot as published until the owner updates it", async () => {
    const { id: shareId, slug } = await publish();
    const store = api.app.get<ArchiveStore>(ARCHIVE_STORE);
    const grown = session(api.context.userId);
    grown.turns.push({ id: id(11), ordinal: 3, parentId: id(9), role: "user", createdAt: "2026-12-01T10:00:00.000Z",
      blocks: [{ id: id(12), kind: "text", text: "a later turn" }] });
    await store.saveSession(api.context, grown);
    expect(JSON.stringify((await read(slug)).body)).not.toContain("a later turn");

    const refreshed = await api.request("POST", `/sharing/public/${shareId}/snapshot`, { body: { redactionReviewId: await review() } });
    expect(refreshed.status).toBe(200);
    expect(JSON.stringify((await read(slug)).body)).toContain("a later turn");
    await store.saveSession(api.context, session(api.context.userId));
  });

  it("stops serving the moment it is unpublished, and counts views", async () => {
    const { id: shareId, slug } = await publish();
    await read(slug);
    await read(slug);
    const listed = arr((await api.request("GET", "/sharing/public")).body).find((item) => item.id === shareId);
    expect(listed?.viewCount).toBe(2);
    expect((await api.request("DELETE", `/sharing/public/${shareId}`)).status).toBe(204);
    expect((await read(slug)).status).toBe(404);
  });

  it("stops serving once it expires, and 404s an unknown slug the same way", async () => {
    const { slug } = await publish({ expiresAt: "2020-01-01T00:00:00.000Z" });
    expect((await read(slug)).status).toBe(404);
    expect((await read("no-such-page")).status).toBe(404);
  });

  it("serves preview tags for link crawlers, with noindex unless allowed", async () => {
    const hidden = await publish();
    const card = await fetch(`${api.baseUrl}/v1/public/sessions/${hidden.slug}/card`);
    expect(card.headers.get("x-robots-tag")).toBe("noindex");
    const html = await card.text();
    expect(html).toContain('property="og:title" content="Fix the flaky upload test"');
    expect(html).toContain(`/s/${hidden.slug}`);
    const open = await publish({ allowIndexing: true });
    const indexed = await fetch(`${api.baseUrl}/v1/public/sessions/${open.slug}/card`);
    expect(indexed.headers.get("x-robots-tag")).toBeNull();
  });

  it("limits reads per address", async () => {
    const { slug } = await publish();
    process.env.MEMOAR_PUBLIC_RATE_LIMIT = "2/60";
    try {
      const statuses = [];
      for (let attempt = 0; attempt < 4; attempt += 1) statuses.push((await read(slug)).status);
      expect(statuses).toContain(429);
    } finally {
      delete process.env.MEMOAR_PUBLIC_RATE_LIMIT;
    }
  });
});
