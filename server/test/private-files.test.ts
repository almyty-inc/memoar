import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ArchiveStore } from "../src/archive-store.js";
import { ARCHIVE_STORE } from "../src/tokens.js";
import { FIXTURE_SESSION_ID, arr, startTestApi, type TestApi } from "./helpers/http-app.js";

let api: TestApi;
const files = "/sessions/" + FIXTURE_SESSION_ID + "/files";
const bytes = Buffer.from([0, 7, 255, 13, 42]);
const digest = createHash("sha256").update(bytes).digest("hex");
const name = "résultat.dat";

beforeAll(async () => { api = await startTestApi(); });
afterAll(async () => api.close());

function upload(filename = name, sha = digest, kind = "output") {
  return fetch(api.baseUrl + "/v1" + files + "/" + sha + "?kind=" + kind, {
    method: "PUT",
    headers: {
      authorization: "Bearer " + api.token,
      "content-type": "application/octet-stream",
      "x-memoar-file-name": encodeURIComponent(filename),
    },
    body: bytes,
  });
}

it("validates the name, category and digest before saving any bytes", async () => {
  expect((await upload("../unsafe")).status).toBe(400);
  expect((await upload(".env")).status).toBe(400);
  expect((await upload(name, digest, "project")).status).toBe(400);
  expect((await upload(name, "f".repeat(64))).status).toBe(422);
  expect(arr((await api.request("GET", files)).body)).toEqual([]);
});

it("keeps a single private copy and never embeds its metadata in the transcript or export", async () => {
  const put = await upload();
  expect(put.status).toBe(200);
  expect(await put.json()).toMatchObject({ name, kind: "output", size: bytes.length, id: digest });
  expect((await upload()).status).toBe(200);
  expect((await upload("other.dat")).status).toBe(409);
  expect(arr((await api.request("GET", files)).body)).toHaveLength(1);
  const response = await fetch(api.baseUrl + "/v1" + files + "/" + digest, { headers: { authorization: "Bearer " + api.token } });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("content-disposition")).toContain(encodeURIComponent(name));
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  for (const suffix of ["", "/export?format=canonical"]) {
    const view = await api.request("GET", "/sessions/" + FIXTURE_SESSION_ID + suffix);
    expect(view.status).toBe(200);
    expect(JSON.stringify(view.body)).not.toContain(name);
    expect(JSON.stringify(view.body)).not.toContain(digest);
  }
  expect((await api.request("GET", files, { token: null })).status).toBe(401);
  const storage = api.app.get<ArchiveStore>(ARCHIVE_STORE).privateFiles;
  const other = { ...api.context, userId: "0191cafe-0000-7000-8000-00000000eeee" };
  expect(await storage.list(other, FIXTURE_SESSION_ID)).toEqual([]);
  expect(await storage.get(other, FIXTURE_SESSION_ID, digest)).toBeUndefined();
  expect((await api.request("DELETE", files + "/" + digest)).status).toBe(204);
  expect((await api.request("GET", files + "/" + digest)).status).toBe(404);
});
