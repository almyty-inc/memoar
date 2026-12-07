import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore } from "../src/archive-store.js";
import { ARCHIVE_STORE } from "../src/tokens.js";
import { seedMachine, TEST_SESSION } from "./fixtures/archive.js";
import { arr, obj, startTestApi, str, type TestApi } from "./helpers/http-app.js";

let api: TestApi;
let store: ArchiveStore;
const MACHINE = "0191cafe-0000-7000-8000-0000000000f1";

beforeAll(async () => {
  api = await startTestApi();
  store = api.app.get<ArchiveStore>(ARCHIVE_STORE);
  await store.saveSession(api.context, { ...TEST_SESSION, visibility: { scope: "private", ownerId: api.context.userId } });
  await seedMachine(store, api.context, MACHINE, "memory-facts-suite");
}, 30_000);
afterAll(async () => { if (api) await api.close(); });

describe("facts saved from a session", () => {
  it("saves a fact cited to its session and lists it under the session's project", async () => {
    const created = await api.request("POST", "/memory/facts", {
      body: { sessionId: TEST_SESSION.id, markdown: "Keep raw bytes before parsing.", topic: "raw artifacts", kind: "decision", turnStart: 0, turnEnd: 1 },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      sessionId: TEST_SESSION.id,
      sessionTitle: TEST_SESSION.title,
      workspace: "/workspace/memoar",
      kind: "decision",
      origin: "manual",
      turnStart: 0,
      turnEnd: 1,
    });

    const listed = await api.request("GET", "/memory/facts?workspace=%2Fworkspace%2Fmemoar");
    expect(arr(listed.body, "items").map((fact) => fact.markdown)).toContain("Keep raw bytes before parsing.");
    const elsewhere = await api.request("GET", "/memory/facts?workspace=%2Fworkspace%2Fother");
    expect(arr(elsewhere.body, "items")).toEqual([]);
  });

  it("does not take a tag or a pin for a fact", async () => {
    await api.request("POST", "/annotations", { body: { sessionId: TEST_SESSION.id, kind: "tag", value: { label: "parser" } } });
    const listed = await api.request("GET", "/memory/facts");
    expect(arr(listed.body, "items").every((fact) => typeof fact.markdown === "string" && fact.markdown !== "")).toBe(true);
  });

  it("edits and deletes a fact", async () => {
    const created = await api.request("POST", "/memory/facts", { body: { sessionId: TEST_SESSION.id, markdown: "Draft wording." } });
    const id = str(created.body, "id");
    expect(created.body).toMatchObject({ kind: "fact", topic: null });

    const edited = await api.request("PATCH", `/memory/facts/${id}`, { body: { markdown: "Final wording.", kind: "convention" } });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ markdown: "Final wording.", kind: "convention", sessionTitle: TEST_SESSION.title });

    expect((await api.request("DELETE", `/memory/facts/${id}`)).status).toBe(204);
    expect((await api.request("DELETE", `/memory/facts/${id}`)).status).toBe(404);
  });

  it("refuses a fact for a session that does not exist, and an empty one", async () => {
    const missing = await api.request("POST", "/memory/facts", { body: { sessionId: "0191cafe-0000-7000-8000-00000000ffff", markdown: "x" } });
    expect(missing.status).toBe(404);
    const empty = await api.request("POST", "/memory/facts", { body: { sessionId: TEST_SESSION.id, markdown: "" } });
    expect(empty.status).toBe(400);
  });

  it("puts facts written by hand into the project memory agents read", async () => {
    await api.request("POST", "/memory/facts", { body: { sessionId: TEST_SESSION.id, markdown: "Agents read this fact." } });
    const exported = await api.request("POST", "/distillation/projects/export?workspace=%2Fworkspace%2Fmemoar");
    expect(str(exported.body, "markdown")).toContain("Agents read this fact.");
  });
});

describe("when a memory file changed", () => {
  const capture = (text: string, capturedAt: string, modifiedAt?: string) => ({
    scope: "global",
    machineId: MACHINE,
    path: "/home/someone/.claude/CLAUDE.md",
    readers: ["claude-code"],
    text,
    capturedAt,
    ...(modifiedAt ? { modifiedAt } : {}),
  });

  it("dates a file by its own modification time and keeps it across syncs of the same text", async () => {
    const first = await api.request("POST", "/memory", { body: capture("One rule.", "2026-12-01T10:00:00.000Z", "2026-11-20T08:00:00.000Z") });
    expect(str(obj(first.body, "document"), "changedAt")).toBe("2026-11-20T08:00:00.000Z");
    expect(str(obj(first.body, "revision"), "modifiedAt")).toBe("2026-11-20T08:00:00.000Z");

    const resync = await api.request("POST", "/memory", { body: capture("One rule.", "2026-12-05T10:00:00.000Z", "2026-11-20T08:00:00.000Z") });
    const document = obj(resync.body, "document");
    expect(str(document, "capturedAt"), "the sync time still moves").toBe("2026-12-05T10:00:00.000Z");
    expect(str(document, "changedAt"), "the change time does not").toBe("2026-11-20T08:00:00.000Z");
  });

  it("falls back to the first capture of new text when the agent sends no modification time", async () => {
    const changed = await api.request("POST", "/memory", { body: capture("Two rules.", "2026-12-06T10:00:00.000Z") });
    expect(str(obj(changed.body, "document"), "changedAt")).toBe("2026-12-06T10:00:00.000Z");
    const again = await api.request("POST", "/memory", { body: capture("Two rules.", "2026-12-07T10:00:00.000Z") });
    expect(str(obj(again.body, "document"), "changedAt")).toBe("2026-12-06T10:00:00.000Z");
  });
});
