import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { arr, FIXTURE_SESSION_ID, obj, startTestApi, str, TEST_ACCOUNT, type JsonBody, type TestApi } from "./helpers/http-app.js";

let api: TestApi;
let writerKey: string;

async function mcpTool(headers: Record<string, string>, name: string, args: Record<string, unknown>): Promise<JsonBody> {
  const response = await fetch(`${api.baseUrl}/mcp`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = JSON.parse(await response.text()) as { result: { isError?: boolean; content: { text: string }[]; structuredContent?: JsonBody } };
  if (body.result.isError) throw new Error(body.result.content[0]!.text);
  return body.result.structuredContent!;
}

async function notesOnFixture(): Promise<JsonBody[]> {
  const listed = await api.request("GET", `/annotations?sessionId=${FIXTURE_SESSION_ID}`);
  return arr(listed.body).filter((annotation) => annotation.kind === "note" || annotation.kind === "summary");
}

beforeAll(async () => {
  api = await startTestApi();
  writerKey = str((await api.request("POST", "/auth/api-keys", {
    body: { name: "release script", scopes: ["mcp:use", "archive:read", "archive:write"] },
  })).body, "secret");
}, 30_000);
afterAll(async () => { if (api) await api.close(); });

describe("who wrote a note", () => {
  it("is the signed-in person for a note written in the web app, whatever the body claims", async () => {
    const forged = await api.request("POST", "/annotations", {
      body: { sessionId: FIXTURE_SESSION_ID, kind: "note", value: { markdown: "forged" }, author: { kind: "agent", id: "x", name: "forged" } },
    });
    expect(forged.status, "the author is the server's to fill").toBe(400);
    const created = await api.request("POST", "/annotations", {
      body: { sessionId: FIXTURE_SESSION_ID, kind: "note", value: { markdown: "person wrote this" } },
    });
    expect(created.status).toBe(201);
    expect(obj(created.body, "author")).toMatchObject({ kind: "user", name: TEST_ACCOUNT.email });
  });

  it("is the API key, by name, for a note written with a key outside MCP", async () => {
    const created = await api.request("POST", "/annotations", {
      token: null, headers: { "x-memoar-key": writerKey },
      body: { sessionId: FIXTURE_SESSION_ID, kind: "summary", value: { text: "key wrote this summary" } },
    });
    expect(created.status).toBe(201);
    expect(obj(created.body, "author")).toMatchObject({ kind: "api_key", name: "release script" });
  });

  it("is an agent for save_note over MCP, named by the handshake client or by the key", async () => {
    const direct = await mcpTool({ "x-memoar-key": writerKey }, "save_note", { sessionId: FIXTURE_SESSION_ID, markdown: "agent wrote this with a key" });
    expect(obj(obj(direct, "annotation"), "author")).toMatchObject({ kind: "agent", name: "release script" });

    const handshake = await api.request("POST", "/mcp/auth/handshake", {
      token: null, headers: { "x-memoar-key": writerKey }, body: { clientName: "codex", protocolVersion: "2025-06-18" },
    });
    const token = str(handshake.body, "accessToken");
    const viaToken = await mcpTool({ authorization: `Bearer ${token}` }, "add_annotation", {
      sessionId: FIXTURE_SESSION_ID, kind: "note", value: { markdown: "agent wrote this with a token" },
    });
    expect(obj(obj(viaToken, "annotation"), "author")).toMatchObject({ kind: "agent", name: "codex" });

    const listed = await mcpTool({ "x-memoar-key": writerKey }, "list_annotations", { sessionId: FIXTURE_SESSION_ID });
    expect(arr(listed).every((annotation) => "author" in annotation)).toBe(true);
  });
});

describe("where notes show up", () => {
  it("counts them on every list and timeline row", async () => {
    const expected = (await notesOnFixture()).length;
    expect(expected).toBeGreaterThan(0);
    const list = await api.request("GET", "/sessions");
    const row = arr(list.body).find((session) => session.id === FIXTURE_SESSION_ID);
    expect(row?.noteCount).toBe(expected);

    const timeline = await api.request("GET", "/sessions/timeline");
    const rows = arr(timeline.body, "groups").flatMap((group) => arr(group, "sessions"));
    expect(rows.find((session) => session.id === FIXTURE_SESSION_ID)?.noteCount).toBe(expected);
  });

  it("finds a session by its note and says the hit is a note", async () => {
    await api.request("POST", "/annotations", {
      body: { sessionId: FIXTURE_SESSION_ID, kind: "note", value: { markdown: "remember the quokkaharbor rollout" } },
    });
    const found = await api.request("GET", "/search?q=quokkaharbor");
    const row = arr(found.body).find((session) => session.id === FIXTURE_SESSION_ID);
    expect(row, "a word only the note holds finds the session").toBeDefined();
    expect(obj(row!, "noteHit")).toMatchObject({ kind: "note" });
    expect(str(obj(row!, "noteHit"), "excerpt")).toContain("quokkaharbor");
    expect(row!.noteCount).toBeGreaterThan(0);
  });

  it("lists every note and summary in the all-notes view, with author and agent, and filters by them", async () => {
    const all = arr((await api.request("GET", "/memory/facts")).body);
    const texts = all.map((fact) => fact.markdown);
    expect(texts).toEqual(expect.arrayContaining(["person wrote this", "key wrote this summary", "agent wrote this with a token"]));
    const summary = all.find((fact) => fact.markdown === "key wrote this summary")!;
    expect(summary).toMatchObject({ noteKind: "summary", source: "codex", author: { kind: "api_key", name: "release script" } });

    const agents = arr((await api.request("GET", "/memory/facts?authorKind=agent")).body);
    expect(agents.length).toBeGreaterThan(0);
    expect(agents.every((fact) => obj(fact, "author").kind === "agent")).toBe(true);
    expect(arr((await api.request("GET", "/memory/facts?agent=claude-code")).body)).toEqual([]);
    expect(arr((await api.request("GET", "/memory/facts?authorKind=unknown")).body)).toEqual([]);
  });
});
