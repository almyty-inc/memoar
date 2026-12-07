import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { arr, str, FIXTURE_SESSION_ID, startTestApi, type TestApi } from "./helpers/http-app.js";

let api: TestApi;

beforeAll(async () => { api = await startTestApi(); }, 30_000);
afterAll(async () => { if (api) await api.close(); });

const UNKNOWN = "0191cafe-0000-7000-8000-00000000dead";

async function newCollection(name: string): Promise<string> {
  const created = await api.request("POST", "/collections", { body: { name, description: "before" } });
  expect(created.status).toBe(201);
  return str(created.body, "id");
}

describe("HTTP surface: editing a collection", () => {
  it("renames a collection and clears its description", async () => {
    const id = await newCollection("draft name");
    const renamed = await api.request("PATCH", `/collections/${id}`, { body: { name: "Retrieval quality" } });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id, name: "Retrieval quality", description: "before" });

    const cleared = await api.request("PATCH", `/collections/${id}`, { body: { description: "" } });
    expect(cleared.body).toMatchObject({ name: "Retrieval quality" });
    expect(cleared.body).not.toHaveProperty("description");
  });

  it("refuses an empty name and an unknown collection", async () => {
    const id = await newCollection("keeps its name");
    expect((await api.request("PATCH", `/collections/${id}`, { body: { name: "" } })).status).toBe(400);
    expect((await api.request("PATCH", `/collections/${UNKNOWN}`, { body: { name: "x" } })).status).toBe(404);
  });

  it("deletes a collection and leaves its sessions in the archive", async () => {
    const id = await newCollection("to delete");
    await api.request("PUT", `/collections/${id}/sessions/${FIXTURE_SESSION_ID}`);
    expect((await api.request("DELETE", `/collections/${id}`)).status).toBe(204);
    expect((await api.request("GET", `/collections/${id}/sessions`)).status).toBe(404);
    expect((await api.request("DELETE", `/collections/${id}`)).status).toBe(404);
    expect((await api.request("GET", `/sessions/${FIXTURE_SESSION_ID}`)).status).toBe(200);
    const listed = arr((await api.request("GET", "/collections")).body);
    expect(listed.some((item) => (item as { id: string }).id === id)).toBe(false);
  });
});

describe("HTTP surface: adding several sessions at once", () => {
  it("adds readable sessions once and skips ids it cannot read", async () => {
    const id = await newCollection("bulk");
    const added = await api.request("POST", `/collections/${id}/sessions`, { body: { sessionIds: [FIXTURE_SESSION_ID, FIXTURE_SESSION_ID, UNKNOWN] } });
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ id, sessionCount: 1 });

    const again = await api.request("POST", `/collections/${id}/sessions`, { body: { sessionIds: [FIXTURE_SESSION_ID] } });
    expect(again.body).toMatchObject({ sessionCount: 1 });
    expect(arr((await api.request("GET", `/collections/${id}/sessions`)).body)).toHaveLength(1);
  });

  it("refuses an empty list, a malformed id and an unknown collection", async () => {
    const id = await newCollection("bulk refusals");
    expect((await api.request("POST", `/collections/${id}/sessions`, { body: { sessionIds: [] } })).status).toBe(400);
    expect((await api.request("POST", `/collections/${id}/sessions`, { body: { sessionIds: ["nope"] } })).status).toBe(400);
    expect((await api.request("POST", `/collections/${UNKNOWN}/sessions`, { body: { sessionIds: [FIXTURE_SESSION_ID] } })).status).toBe(404);
  });
});
