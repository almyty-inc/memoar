import express from "express";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import { judge } from "../src/cleanup/artifact-cleanup.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { IngestPipeline, MemoryObjectStorage } from "../src/ingest.js";
import { receive } from "../src/ingest/append-upload.js";
import { attachmentSourceFor, isAttachmentSource } from "../src/ingest/attachment-source.js";
import { ingestLimit, maxArtifactBytes, MAX_ARTIFACT_BYTES } from "../src/ingest/limits.js";
import { contentDisposition } from "../src/ingest/object-storage.js";
import { wholeUpload } from "../src/ingest/object-upload.js";
import { releaseBody, requestChunks } from "../src/ingest/upload-body.js";
import { uploadOptions } from "../src/ingest/upload-options.js";

const context: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000c1", userId: "0191cafe-0000-7000-8000-0000000000c2", scopes: ["*"], authType: "dev",
};

describe("attachment sources", () => {
  it("are the sources ending in -file, with or without a version", () => {
    expect(isAttachmentSource("chatgpt-web-file")).toBe(true);
    expect(isAttachmentSource("claude-web-file@v1")).toBe(true);
    expect(isAttachmentSource("chatgpt-web")).toBe(false);
    expect(isAttachmentSource("profile")).toBe(false);
  });

  it("are named after the session's tool", () => {
    expect(attachmentSourceFor("chatgpt-web")).toBe("chatgpt-web-file");
    expect(attachmentSourceFor("claude-web")).toBe("claude-web-file");
    expect(attachmentSourceFor("chatgpt-web-file")).toBeNull();
    expect(attachmentSourceFor("")).toBeNull();
  });
});

describe("upload options", () => {
  const base = { source: "codex", base: undefined, offset: undefined, contentType: undefined, fileName: undefined };

  it("are empty for an ordinary upload", () => {
    expect(uploadOptions(base)).toEqual({});
  });

  it("read an append and refuse a half or malformed one", () => {
    expect(uploadOptions({ ...base, base: "a".repeat(64), offset: "120" })).toEqual({ append: { base: "a".repeat(64), offset: 120 } });
    expect(() => uploadOptions({ ...base, base: "a".repeat(64) })).toThrow(/together/u);
    expect(() => uploadOptions({ ...base, base: "A".repeat(64), offset: "1" })).toThrow(/digest/u);
    expect(() => uploadOptions({ ...base, base: "a".repeat(64), offset: "01" })).toThrow(/offset/u);
    expect(() => uploadOptions({ ...base, base: "a".repeat(64), offset: "9007199254740993" })).toThrow(/offset/u);
  });

  it("read file headers only for an attachment source, decoding the name", () => {
    expect(uploadOptions({ ...base, contentType: "text/plain", fileName: "x" })).toEqual({});
    expect(uploadOptions({ ...base, source: "claude-web-file", contentType: " image/png ", fileName: "%E6%97%A5%20a.png" }))
      .toEqual({ attachment: { contentType: "image/png", fileName: "日 a.png" } });
    expect(uploadOptions({ ...base, source: "claude-web-file" })).toEqual({ attachment: { contentType: null, fileName: null } });
  });
});

describe("the artifact limit", () => {
  it("defaults to 1 GiB and takes a valid override only", () => {
    expect(maxArtifactBytes({})).toBe(MAX_ARTIFACT_BYTES);
    expect(MAX_ARTIFACT_BYTES).toBe(1024 * 1024 * 1024);
    expect(maxArtifactBytes({ MEMOAR_MAX_ARTIFACT_BYTES: "1048576" })).toBe(1_048_576);
    expect(maxArtifactBytes({ MEMOAR_MAX_ARTIFACT_BYTES: "lots" })).toBe(MAX_ARTIFACT_BYTES);
  });

  it("still lets the older JSONL window raise a lower limit for Claude Code and Codex only", () => {
    const env = { MEMOAR_MAX_ARTIFACT_BYTES: String(256 * 1024 * 1024), MEMOAR_MAX_JSONL_BYTES: String(448 * 1024 * 1024) };
    expect(ingestLimit("claude-code", env)).toBe(448 * 1024 * 1024);
    expect(ingestLimit("codex@rollout-v1", env)).toBe(448 * 1024 * 1024);
    expect(ingestLimit("copilot", env)).toBe(256 * 1024 * 1024);
    expect(ingestLimit("codex", { MEMOAR_MAX_JSONL_BYTES: String(8 * 1024 * 1024 * 1024) })).toBe(MAX_ARTIFACT_BYTES);
    expect(ingestLimit("codex", {})).toBe(MAX_ARTIFACT_BYTES);
  });
});

describe("a download's Content-Disposition", () => {
  it("quotes an ASCII stand-in and carries the real name as UTF-8", () => {
    expect(contentDisposition("plain.txt")).toBe("attachment; filename=\"plain.txt\"; filename*=UTF-8''plain.txt");
    expect(contentDisposition("a\"b\\c'(d)*.txt")).toBe("attachment; filename=\"a_b_c'(d)*.txt\"; filename*=UTF-8''a%22b%5Cc%27%28d%29%2A.txt");
    expect(contentDisposition("日.txt")).toBe("attachment; filename=\"_.txt\"; filename*=UTF-8''%E6%97%A5.txt");
  });
});

describe("a streamed zstd upload", () => {
  it("counts the decompressed bytes against the limit, not the compressed ones", async () => {
    const app = express();
    app.put("/", (req, res) => {
      const stored: Uint8Array[] = [];
      const upload = wholeUpload({ put: (_key, bytes) => { stored.push(bytes); return Promise.resolve(); } }, "k", "application/octet-stream");
      receive([{ chunks: requestChunks(req, 1024) }], 1024, upload)
        .then(async (received) => { await upload.complete(); res.status(201).send(`${received.size}:${stored[0]?.byteLength}`); })
        .catch((error: { getStatus?: () => number }) => { releaseBody(req); res.status(error.getStatus?.() ?? 500).end(); });
    });
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("no port");
      const send = async (body: Buffer, encoding = "zstd") => {
        const response = await fetch(`http://127.0.0.1:${address.port}`, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream", "content-encoding": encoding, "x-memoar-source": "codex" },
          body,
        });
        return { status: response.status, text: await response.text() };
      };
      expect(await send(zstdCompressSync(Buffer.alloc(1024, 0x61)))).toEqual({ status: 201, text: "1024:1024" });
      expect((await send(zstdCompressSync(Buffer.alloc(1025, 0x61)))).status).toBe(413);
      expect((await send(zstdCompressSync(Buffer.alloc(64 * 1024 * 1024, 0x61)))).status).toBe(413);
      expect((await send(gzipSync(Buffer.alloc(100, 0x62)), "gzip")).text).toBe("100:100");
      expect((await send(Buffer.from("not zstd at all"))).status).toBe(400);
      expect((await send(Buffer.from("x"), "compress")).status).toBe(415);
    } finally {
      server.close();
    }
  });
});

describe("the pipeline and cleanup on an attachment file", () => {
  it("never parses one, even when a manifest queued it", async () => {
    const store = new DevArchiveStore();
    const objects = new MemoryObjectStorage();
    const bytes = Buffer.from(JSON.stringify({ mapping: {}, title: "a file shaped like a conversation" }));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const objectKey = `tenants/${context.tenantId}/raw/${sha256}`;
    await objects.put(objectKey, bytes);
    await store.saveRawArtifact(context, {
      id: "0191cafe-0000-7000-8000-0000000000c3", tenantId: context.tenantId, sessionIds: [], sha256, size: bytes.byteLength, objectKey,
      status: "stored_attachment", source: "chatgpt-web-file", sourcePath: "chatgpt-web/a/files/file-1", capturedAt: "2026-12-01T00:00:00.000Z", diagnostic: null,
    });

    expect(await new IngestPipeline(store, objects).process(context, sha256)).toEqual({ status: "stored_attachment", sessionIds: [] });
    expect((await store.getRawArtifact(context, sha256))?.status).toBe("stored_attachment");
  });

  it("keeps one through artifact cleanup", () => {
    expect(judge({
      id: "x", tenantId: context.tenantId, sha256: "a".repeat(64), objectKey: "k", status: "stored_attachment",
      source: "chatgpt-web-file", sourcePath: "chatgpt-web/a/files/file-1", size: 1, capturedAt: "2026-12-01T00:00:00.000Z", sessionCount: 0,
    })).toEqual({ action: "keep" });
  });
});

describe("finding attachment files in the memory store", () => {
  it("takes the newest per file id, only from the asked source and this tenant", async () => {
    const store = new DevArchiveStore();
    const save = (id: string, tenant: TenantContext, source: string, path: string, at: string, status: "stored_attachment" | "stored" = "stored_attachment") =>
      store.saveRawArtifact(tenant, {
        id, tenantId: tenant.tenantId, sessionIds: [], sha256: createHash("sha256").update(id).digest("hex"), size: 1, objectKey: id,
        status, source, sourcePath: path, capturedAt: at, diagnostic: null,
      });
    const other = { ...context, tenantId: "0191cafe-0000-7000-8000-0000000000d9" };
    await save("old", context, "chatgpt-web-file", "chatgpt-web/a/files/f1", "2026-12-01T00:00:00.000Z");
    await save("new", context, "chatgpt-web-file@v1", "chatgpt-web/b/files/f1", "2026-12-02T00:00:00.000Z");
    await save("claude", context, "claude-web-file", "claude-web/a/files/f2", "2026-12-03T00:00:00.000Z");
    await save("suffix", context, "chatgpt-web-file", "chatgpt-web/a/files/xf2", "2026-12-03T00:00:00.000Z");
    await save("transcript", context, "chatgpt-web-file", "chatgpt-web/a/files/f3", "2026-12-03T00:00:00.000Z", "stored");
    await save("foreign", other, "chatgpt-web-file", "chatgpt-web/a/files/f4", "2026-12-03T00:00:00.000Z");

    const found = await store.findAttachmentFiles(context, "chatgpt-web-file", ["f1", "f2", "f3", "f4"]);

    expect([...found].map(([id, file]) => [id, file.id])).toEqual([["f1", "new"]]);
  });
});
