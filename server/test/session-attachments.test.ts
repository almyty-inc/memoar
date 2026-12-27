import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore, ArchivedSession, TenantContext } from "../src/archive-store.js";
import { ARCHIVE_STORE } from "../src/tokens.js";
import { TEST_SESSION } from "./fixtures/archive.js";
import { arr, obj, startTestApi, type JsonBody, type TestApi } from "./helpers/http-app.js";

/**
 * An attachment block and the file behind it.
 *
 * A ChatGPT or Claude conversation names its files by the service's own id.
 * The account sync uploads each file under `<service>-file` at a path ending
 * in `/files/<id>`, so whether a block's file was archived is a lookup done
 * when the session is read, and the download is a redirect to that file.
 */
let api: TestApi;

const SESSION_ID = "0191cafe-0000-7000-8000-00000000e001";
const ARCHIVED_BLOCK = "0191cafe-0000-7000-8000-00000000e004";
const MISSING_BLOCK = "0191cafe-0000-7000-8000-00000000e005";
const NO_REF_BLOCK = "0191cafe-0000-7000-8000-00000000e006";
const TEXT_BLOCK = "0191cafe-0000-7000-8000-00000000e007";
const FOREIGN_SESSION = "0191cafe-0000-7000-8000-00000000e101";
const FOREIGN_BLOCK = "0191cafe-0000-7000-8000-00000000e104";
const OTHER: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000bb", userId: "0191cafe-0000-7000-8000-0000000000bb", scopes: ["*"], authType: "dev",
};

function chatSession(id: string, blockIds: { archived: string; missing: string; noRef: string; text: string }, owner: string): ArchivedSession {
  return {
    ...TEST_SESSION,
    id,
    source: { vendor: "openai", tool: "chatgpt-web", version: "2026-12", machineId: TEST_SESSION.source.machineId, nativeSessionId: `chat-${id}` },
    visibility: { scope: "private", ownerId: owner },
    turns: [{
      id: `${id.slice(0, -4)}f003`, ordinal: 0, parentId: null, role: "user", createdAt: "2026-12-01T10:00:00.000Z",
      blocks: [
        { id: blockIds.text, kind: "text", text: "Here are two files." },
        { id: blockIds.archived, kind: "attachment", name: "notes.pdf", mimeType: "application/pdf", artifactRef: "file-archived", data: { referenceOnly: true, size: 11 } },
        { id: blockIds.missing, kind: "attachment", name: "lost.png", artifactRef: "file-never-uploaded", data: { referenceOnly: true } },
        { id: blockIds.noRef, kind: "attachment", name: "pasted.txt", data: { referenceOnly: true } },
      ],
    }],
  };
}

async function uploadFile(bytes: Buffer, fileId: string, name: string, token = api.token): Promise<number> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const response = await fetch(`${api.baseUrl}/v1/ingest/artifacts/${sha256}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/octet-stream",
      "x-memoar-source": "chatgpt-web-file",
      "x-memoar-source-path": encodeURIComponent(`chatgpt-web/account/files/${fileId}`),
      "x-memoar-content-type": "application/pdf",
      "x-memoar-file-name": encodeURIComponent(name),
    },
    body: bytes,
  });
  await response.text();
  return response.status;
}

/** The redirect itself, not wherever it points: `memory://` is not fetchable. */
async function download(sessionId: string, blockId: string): Promise<Response> {
  return fetch(`${api.baseUrl}/v1/sessions/${sessionId}/attachments/${blockId}`, {
    headers: { authorization: `Bearer ${api.token}` },
    redirect: "manual",
  });
}

beforeAll(async () => {
  api = await startTestApi();
  const store = api.app.get<ArchiveStore>(ARCHIVE_STORE);
  await store.saveSession(api.context, chatSession(SESSION_ID, { archived: ARCHIVED_BLOCK, missing: MISSING_BLOCK, noRef: NO_REF_BLOCK, text: TEXT_BLOCK }, api.context.userId));
  // Another account with a session, a block and an archived file of its own.
  await store.saveSession(OTHER, chatSession(FOREIGN_SESSION, {
    archived: FOREIGN_BLOCK, missing: "0191cafe-0000-7000-8000-00000000e105",
    noRef: "0191cafe-0000-7000-8000-00000000e106", text: "0191cafe-0000-7000-8000-00000000e107",
  }, OTHER.userId));
  const foreign = Buffer.from("another account's file");
  const sha256 = createHash("sha256").update(foreign).digest("hex");
  await store.saveRawArtifact(OTHER, {
    id: "0191cafe-0000-7000-8000-00000000e1aa", tenantId: OTHER.tenantId, sessionIds: [], sha256, size: foreign.byteLength,
    objectKey: `tenants/${OTHER.tenantId}/raw/${sha256}`, status: "stored_attachment", source: "chatgpt-web-file",
    sourcePath: "chatgpt-web/other/files/file-archived", capturedAt: new Date().toISOString(), diagnostic: null,
  });
  expect(await uploadFile(Buffer.from("first copy."), "file-archived", "notes v1.pdf")).toBe(201);
  expect(await uploadFile(Buffer.from("newer copy."), "file-archived", "notes – final.pdf")).toBe(201);
}, 30_000);

afterAll(async () => { if (api) await api.close(); });

function blocksOf(body: JsonBody): JsonBody[] {
  return arr(body, "turns").flatMap((turn) => arr(turn, "blocks"));
}

describe("reading a session with attachments", () => {
  it("says of each attachment block whether its file was archived", async () => {
    const response = await api.request("GET", `/sessions/${SESSION_ID}`);
    expect(response.status).toBe(200);
    const blocks = new Map(blocksOf(response.body).map((block) => [block.id, block]));
    expect(obj(blocks.get(ARCHIVED_BLOCK)!, "data")).toEqual({ referenceOnly: true, size: 11, archived: true });
    expect(obj(blocks.get(MISSING_BLOCK)!, "data")).toEqual({ referenceOnly: true, archived: false });
    expect(obj(blocks.get(NO_REF_BLOCK)!, "data")).toEqual({ referenceOnly: true, archived: false });
    expect(blocks.get(TEXT_BLOCK)?.data).toBeUndefined();
  });

  it("leaves sessions without attachments as they were", async () => {
    const response = await api.request("GET", `/sessions/${TEST_SESSION.id}`);
    expect(blocksOf(response.body).every((block) => block.data === undefined)).toBe(true);
  });
});

describe("downloading an attachment", () => {
  it("redirects to a short-lived URL for the newest upload of the file", async () => {
    const response = await download(SESSION_ID, ARCHIVED_BLOCK);
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const location = new URL(response.headers.get("location") ?? "");
    const newest = createHash("sha256").update("newer copy.").digest("hex");
    expect(decodeURIComponent(location.pathname)).toContain(newest);
    expect(location.searchParams.get("response-content-type")).toBe("application/pdf");
    expect(location.searchParams.get("response-content-disposition")).toBe(
      "attachment; filename=\"notes _ final.pdf\"; filename*=UTF-8''notes%20%E2%80%93%20final.pdf",
    );
  });

  it("hands a browser the URL as JSON, since the bucket allows no web origin", async () => {
    const response = await fetch(`${api.baseUrl}/v1/sessions/${SESSION_ID}/attachments/${ARCHIVED_BLOCK}`, {
      headers: { authorization: `Bearer ${api.token}`, accept: "application/json" },
      redirect: "manual",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { url: string; expiresInSeconds: number };
    const newest = createHash("sha256").update("newer copy.").digest("hex");
    expect(decodeURIComponent(new URL(body.url).pathname)).toContain(newest);
    expect(body.expiresInSeconds).toBe(300);
  });

  it("answers not_archived for a file nobody uploaded and for a block with no file id", async () => {
    for (const block of [MISSING_BLOCK, NO_REF_BLOCK]) {
      const response = await download(SESSION_ID, block);
      expect(response.status).toBe(404);
      expect((await response.json() as JsonBody).code).toBe("not_archived");
    }
  });

  it("answers 404 for a block that is not an attachment", async () => {
    const response = await download(SESSION_ID, TEXT_BLOCK);
    expect(response.status).toBe(404);
    expect((await response.json() as JsonBody).code).toBe("not_found");
  });

  it("never serves another account's session, block or file", async () => {
    const response = await download(FOREIGN_SESSION, FOREIGN_BLOCK);
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
  });

  it("requires a credential", async () => {
    const response = await fetch(`${api.baseUrl}/v1/sessions/${SESSION_ID}/attachments/${ARCHIVED_BLOCK}`, { redirect: "manual" });
    expect(response.status).toBe(401);
  });
});
