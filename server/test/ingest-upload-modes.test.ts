import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArchiveStore, TenantContext } from "../src/archive-store.js";
import type { InMemoryJobQueue, ObjectStorage } from "../src/ingest.js";
import { ARCHIVE_STORE, JOB_QUEUE, OBJECT_STORAGE } from "../src/tokens.js";
import { startTestApi, type TestApi } from "./helpers/http-app.js";

/**
 * What `PUT /ingest/artifacts/{sha256}` takes beyond a whole plain file:
 * a zstd body, an append onto an earlier capture of the same path, and a
 * chat service's attachment file. Every older client keeps sending whole
 * uncompressed files, and those must behave exactly as before.
 */
const LIMIT = 1024 * 1024;
let api: TestApi;

beforeAll(async () => {
  api = await startTestApi({ MEMOAR_MAX_ARTIFACT_BYTES: String(LIMIT) });
}, 30_000);

afterAll(async () => {
  delete process.env.MEMOAR_MAX_ARTIFACT_BYTES;
  if (api) await api.close();
});

const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

interface Upload {
  bytes: Uint8Array;
  sha256?: string;
  source?: string;
  path?: string;
  query?: string;
  headers?: Record<string, string>;
}

async function put(upload: Upload): Promise<{ status: number; body: Record<string, unknown> }> {
  const sha256 = upload.sha256 ?? digest(upload.bytes);
  const response = await fetch(`${api.baseUrl}/v1/ingest/artifacts/${sha256}${upload.query ? `?${upload.query}` : ""}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${api.token}`,
      "content-type": "application/octet-stream",
      "x-memoar-source": upload.source ?? "future-vendor@v9",
      "x-memoar-source-path": upload.path ?? "/tmp/upload-modes.jsonl",
      ...upload.headers,
    },
    body: upload.bytes,
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

const store = (): ArchiveStore => api.app.get<ArchiveStore>(ARCHIVE_STORE);
const objects = (): ObjectStorage => api.app.get<ObjectStorage>(OBJECT_STORAGE);

async function held(sha256: string): Promise<Buffer> {
  const artifact = await store().getRawArtifact(api.context, sha256);
  if (!artifact) throw new Error(`no artifact ${sha256}`);
  return Buffer.from(await objects().get(artifact.objectKey));
}

describe("capabilities", () => {
  it("reports what the upload endpoint accepts and the limit it enforces", async () => {
    const response = await api.request("GET", "/capabilities", { token: null });
    expect(response.status).toBe(200);
    expect(response.body.ingest).toEqual({ zstd: true, append: true, attachments: true, maxArtifactBytes: LIMIT, commitLinks: true });
  });
});

describe("a zstd body", () => {
  it("is stored, hashed and sized as the decompressed bytes", async () => {
    const plain = Buffer.from(`${"{\"type\":\"user\",\"text\":\"compressible line\"}\n".repeat(2_000)}`);
    const sha256 = digest(plain);
    const compressed = zstdCompressSync(plain);
    expect(compressed.byteLength).toBeLessThan(plain.byteLength / 10);

    const response = await put({ bytes: compressed, sha256, headers: { "content-encoding": "zstd" } });

    expect(response.status).toBe(201);
    expect((await held(sha256)).equals(plain)).toBe(true);
    expect((await store().getRawArtifact(api.context, sha256))?.size).toBe(plain.byteLength);
  });

  it("is refused with a 413 problem once it decompresses past the limit", async () => {
    // A few kilobytes that expand to twice the limit: the shape of a zip bomb.
    const bomb = zstdCompressSync(Buffer.alloc(2 * LIMIT));
    expect(bomb.byteLength).toBeLessThan(4 * 1024);

    const response = await put({ bytes: bomb, sha256: digest(Buffer.alloc(2 * LIMIT)), headers: { "content-encoding": "zstd" } });

    expect(response.status).toBe(413);
    expect(response.body.code).toBe("payload_too_large");
    expect(await store().getRawArtifact(api.context, digest(Buffer.alloc(2 * LIMIT)))).toBeNull();
  });

  it("is refused as the caller's mistake when it is not zstd at all", async () => {
    const bytes = Buffer.from("plain text claiming to be zstd");
    const response = await put({ bytes, headers: { "content-encoding": "zstd" } });
    expect(response.status).toBe(400);
  });

  it("leaves a whole uncompressed upload exactly as it was", async () => {
    const bytes = Buffer.from("an older client's whole plain file");
    expect((await put({ bytes })).status).toBe(201);
    expect((await put({ bytes })).status).toBe(208);
    expect((await held(digest(bytes))).equals(bytes)).toBe(true);
  });
});

describe("an append upload", () => {
  const path = "/tmp/growing-session.jsonl";
  const first = Buffer.from("{\"turn\":1}\n{\"turn\":2}\n");
  const tail = Buffer.from("{\"turn\":3}\n");
  const whole = Buffer.concat([first, tail]);

  beforeAll(async () => {
    expect((await put({ bytes: first, path })).status).toBe(201);
  });

  it("stores base plus body as a new whole artifact", async () => {
    const response = await put({ bytes: tail, sha256: digest(whole), path, query: `base=${digest(first)}&offset=${first.byteLength}` });

    expect(response.status).toBe(201);
    expect((await held(digest(whole))).equals(whole)).toBe(true);
    // The base stays as it was: it is somebody's earlier capture.
    expect((await held(digest(first))).equals(first)).toBe(true);
  });

  it("works with a compressed body", async () => {
    const more = Buffer.from("{\"turn\":4}\n".repeat(50));
    const grown = Buffer.concat([whole, more]);
    const response = await put({
      bytes: zstdCompressSync(more), sha256: digest(grown), path,
      query: `base=${digest(whole)}&offset=${whole.byteLength}`, headers: { "content-encoding": "zstd" },
    });

    expect(response.status).toBe(201);
    expect((await held(digest(grown))).equals(grown)).toBe(true);
  });

  const conflict = async (upload: Upload): Promise<void> => {
    const response = await put(upload);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("base_mismatch");
  };

  it("answers base_mismatch for a base this account never stored", async () => {
    await conflict({ bytes: tail, sha256: digest(whole), path, query: `base=${"c".repeat(64)}&offset=${first.byteLength}` });
  });

  it("answers base_mismatch for another account's base", async () => {
    const other: TenantContext = { tenantId: "0191cafe-0000-7000-8000-0000000000aa", userId: "0191cafe-0000-7000-8000-0000000000aa", scopes: ["*"], authType: "dev" };
    const foreign = Buffer.from("another account's capture of the same path\n");
    const objectKey = `tenants/${other.tenantId}/raw/${digest(foreign)}`;
    await store().saveRawArtifact(other, {
      id: "0191cafe-0000-7000-8000-0000000000ab", tenantId: other.tenantId, sessionIds: [], sha256: digest(foreign), size: foreign.byteLength,
      objectKey, status: "stored", source: "future-vendor@v9", sourcePath: path, capturedAt: new Date().toISOString(), diagnostic: null,
    });
    await objects().put(objectKey, foreign, "application/octet-stream");

    await conflict({ bytes: tail, sha256: digest(Buffer.concat([foreign, tail])), path, query: `base=${digest(foreign)}&offset=${foreign.byteLength}` });
  });

  it("answers base_mismatch for a base from another source path", async () => {
    await conflict({ bytes: tail, sha256: digest(whole), path: "/tmp/another-session.jsonl", query: `base=${digest(first)}&offset=${first.byteLength}` });
  });

  it("answers base_mismatch when the offset is not the base's length", async () => {
    await conflict({ bytes: tail, sha256: digest(whole), path, query: `base=${digest(first)}&offset=${first.byteLength - 1}` });
  });

  it("answers base_mismatch when base plus body does not hash to the path digest", async () => {
    await conflict({ bytes: Buffer.from("{\"turn\":\"other\"}\n"), sha256: digest(whole), path, query: `base=${digest(first)}&offset=${first.byteLength}` });
  });

  it("is a malformed request without both base and offset", async () => {
    expect((await put({ bytes: tail, sha256: digest(whole), path, query: `base=${digest(first)}` })).status).toBe(400);
    expect((await put({ bytes: tail, sha256: digest(whole), path, query: "offset=3" })).status).toBe(400);
    expect((await put({ bytes: tail, sha256: digest(whole), path, query: `base=${digest(first)}&offset=-1` })).status).toBe(400);
  });

  it("refuses a result past the limit", async () => {
    const big = Buffer.alloc(LIMIT - 10, 0x61);
    const bigPath = "/tmp/near-the-limit.jsonl";
    expect((await put({ bytes: big, path: bigPath })).status).toBe(201);
    const extra = Buffer.alloc(20, 0x62);
    const response = await put({ bytes: extra, sha256: digest(Buffer.concat([big, extra])), path: bigPath, query: `base=${digest(big)}&offset=${big.byteLength}` });
    expect(response.status).toBe(413);
  });
});

describe("a service's attachment file", () => {
  it("is kept as bytes with its media type and name and never queued for parsing", async () => {
    // Shaped like a ChatGPT conversation, so a parse would find one.
    const bytes = Buffer.from(JSON.stringify({ mapping: {}, title: "not a conversation, a file" }));
    const sha256 = digest(bytes);
    const response = await put({
      bytes, source: "chatgpt-web-file", path: "chatgpt-web/account/files/file-upload-modes",
      headers: { "x-memoar-content-type": "application/json", "x-memoar-file-name": "r%C3%A9sum%C3%A9%20%E6%97%A5.json" },
    });

    expect(response.status).toBe(201);
    const status = await api.request("GET", `/ingest/artifacts/${sha256}/status`);
    expect(status.body).toMatchObject({ status: "stored_attachment", source: "chatgpt-web-file", sessionIds: [] });
    const artifact = await store().getRawArtifact(api.context, sha256);
    expect(artifact).toMatchObject({ contentType: "application/json", fileName: "résumé 日.json" });
    const queue = api.app.get<InMemoryJobQueue>(JOB_QUEUE);
    expect(queue.jobs.filter((job) => job.data.sha256 === sha256)).toEqual([]);
  });

  it("ignores the file headers on any other source", async () => {
    const bytes = Buffer.from("a transcript that sent file headers by mistake");
    await put({ bytes, headers: { "x-memoar-content-type": "text/plain", "x-memoar-file-name": "x.txt" } });
    const artifact = await store().getRawArtifact(api.context, digest(bytes));
    expect(artifact?.status).toBe("stored");
    expect(artifact?.contentType ?? null).toBeNull();
  });

  it("refuses a file name with a control character in it", async () => {
    const bytes = Buffer.from("a file with a bad name");
    const response = await put({ bytes, source: "claude-web-file", path: "claude-web/a/files/f1", headers: { "x-memoar-file-name": "a%0Ab.txt" } });
    expect(response.status).toBe(400);
  });
});
