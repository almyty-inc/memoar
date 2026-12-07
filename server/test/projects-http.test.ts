import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { arr, FIXTURE_SESSION_ID, startTestApi, type TestApi } from "./helpers/http-app.js";

/*
  The routes the web app's projects view and session header read, through the
  real application: guards, the global ValidationPipe, and problem documents.
*/
let api: TestApi;

beforeAll(async () => { api = await startTestApi(); }, 30_000);
afterAll(async () => { if (api) await api.close(); });

describe("GET /sessions/{sessionId}/stats", () => {
  it("answers the figures of the whole session", async () => {
    const response = await api.request("GET", `/sessions/${FIXTURE_SESSION_ID}/stats`);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      turns: 2, userPrompts: 1, toolCalls: 0, compactions: 0, filesTouched: 0,
      firstTurnAt: "2026-08-17T09:00:00.000Z", lastTurnAt: "2026-08-17T09:07:00.000Z",
      spanMinutes: 7, activeMinutes: 7, tokens: { input: 622, output: 318, cacheRead: 0 }, models: ["gpt-5"],
    });
    expect(response.body.activity).toHaveLength(24);
  });

  it("is a 404 problem for a session that is not there, and a 400 for one that is not an id", async () => {
    const missing = await api.request("GET", "/sessions/0191cafe-0000-7000-8000-0000000fffff/stats");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/problem+json");
    expect((await api.request("GET", "/sessions/not-a-uuid/stats")).status).toBe(400);
  });
});

describe("GET /sessions with workspace repeated", () => {
  it("matches any of the workspaces, and still takes a single one", async () => {
    const ids = async (query: string) => arr((await api.request("GET", `/sessions?${query}`)).body).map((item) => item.id);
    expect(await ids("workspace=nowhere&workspace=MEMOAR")).toEqual([FIXTURE_SESSION_ID]);
    expect(await ids("workspace=memoar")).toEqual([FIXTURE_SESSION_ID]);
    expect(await ids("workspace=nowhere")).toEqual([]);
  });
});

describe("projects", () => {
  const key = "github.com/example/memoar";
  const path = `/projects/${encodeURIComponent(key)}`;

  it("lists workspace paths with their totals", async () => {
    const response = await api.request("GET", "/projects");
    expect(response.status).toBe(200);
    expect(arr(response.body, "paths")).toContainEqual({
      path: "/workspace/memoar", sessions: 1, lastActivityAt: "2026-08-17T09:07:00.000Z",
      agents: ["codex"], tokenCount: 940, branches: ["main"],
    });
    expect(Array.isArray(response.body.overrides)).toBe(true);
  });

  it("upserts an override under a URL-encoded key, trims the name, and clears it with null", async () => {
    const created = await api.request("PATCH", path, { body: { displayName: "  Memoar  ", addAliases: ["/a", "/b"] } });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ key, displayName: "Memoar", aliases: ["/a", "/b"], hidden: false });
    expect(typeof created.body.updatedAt).toBe("string");

    const cleared = await api.request("PATCH", path, { body: { displayName: null, removeAliases: ["/a"], hidden: true } });
    expect(cleared.status).toBe(200);
    expect(cleared.body).not.toHaveProperty("displayName");
    expect(cleared.body).toMatchObject({ key, aliases: ["/b"], hidden: true });

    const listed = arr((await api.request("GET", "/projects")).body, "overrides");
    expect(listed.find((item) => item.key === key)).toMatchObject({ aliases: ["/b"], hidden: true });
  });

  it("refuses a malformed body as a problem", async () => {
    const cases: Record<string, unknown>[] = [
      { displayName: "   " },
      { displayName: "x".repeat(121) },
      { hidden: "yes" },
      { addAliases: "/a" },
      { addAliases: ["x".repeat(1025)] },
      { addAliases: Array.from({ length: 201 }, (_, index) => `/p${index}`) },
      { surprise: true },
    ];
    for (const body of cases) {
      const response = await api.request("PATCH", path, { body });
      expect(response.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(response.headers.get("content-type")).toContain("application/problem+json");
    }
  });

  it("refuses a change that would leave more than 200 aliases, and keeps the old ones", async () => {
    const crowded = `/projects/${encodeURIComponent("crowded")}`;
    const first = Array.from({ length: 150 }, (_, index) => `/a${index}`);
    expect((await api.request("PATCH", crowded, { body: { addAliases: first } })).status).toBe(200);
    const refused = await api.request("PATCH", crowded, { body: { addAliases: Array.from({ length: 51 }, (_, index) => `/b${index}`) } });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("too_many_aliases");
    const listed = arr((await api.request("GET", "/projects")).body, "overrides");
    expect(listed.find((item) => item.key === "crowded")?.aliases).toHaveLength(150);
  });

  it("refuses a key longer than 512 characters", async () => {
    const response = await api.request("PATCH", `/projects/${"k".repeat(513)}`, { body: { hidden: true } });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("invalid_project_key");
  });
});
