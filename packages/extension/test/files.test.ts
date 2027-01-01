import { describe, expect, it } from "vitest";
import { ChatgptFiles, signed } from "../src/services/chatgpt-files.js";
import { ClaudeFiles, claudeFilePath, ORG_CONTENTS } from "../src/services/claude-files.js";
import { classify, fetched, sendFile } from "../src/services/file-requests.js";
import { isDue, mediaType, retried, sniffed } from "../src/sync/file-pass.js";
import { FakeTransport, ok, status } from "./fakes.js";

const account = { scope: "org-9" };

describe("Claude attachments", () => {
  it("takes the original, then the PDF, then the preview, never the thumbnail", () => {
    const url = (kind: string) => ({ url: `/api/org/files/f/${kind}` });
    const body = { chat_messages: [{
      files_v2: [
        { file_uuid: "a", file_name: "a.pdf", size_bytes: 10, original_asset: url("contents"), document_asset: url("document_pdf"), thumbnail_asset: url("thumbnail") },
        { file_uuid: "b", document_asset: url("document_pdf"), preview_asset: url("preview") },
        { file_uuid: "c", preview_asset: url("preview"), thumbnail_asset: url("thumbnail") },
        { file_uuid: "d", thumbnail_asset: url("thumbnail") },
        { file_uuid: "e", original_asset: { url: "https://elsewhere.invalid/x" } },
      ],
      files: [{ file_uuid: "a" }, { file_uuid: "t", extracted_content: "text" }, "junk"],
    }] };
    const found = new ClaudeFiles().attachments("conv", body);
    expect(found.map((file) => [file.id, file.path])).toEqual([
      ["a", "/api/org/files/f/contents"], ["b", "/api/org/files/f/document_pdf"], ["c", "/api/org/files/f/preview"], ["d", undefined], ["e", undefined],
    ]);
    expect(found[0]).toMatchObject({ name: "a.pdf", size: 10, conversation: "conv" });
    expect(new ClaudeFiles().downloadable(found[3]!)).toBe(false);
  });

  it("reads a files-API blob from the organization contents path", async () => {
    const body = { chat_messages: [{ files: [
      { file_uuid: "blob-1", file_kind: "blob", file_name: "notes.txt", size_bytes: 7 },
      { file_uuid: "sandbox", file_kind: "blob", path: "/mnt/user-data/x" },
    ] }] };
    const [blob, sandbox] = new ClaudeFiles().attachments("conv", body);
    expect(blob?.path).toBe(ORG_CONTENTS);
    expect(claudeFilePath(blob!, account)).toBe("/api/organizations/org-9/files/blob-1/contents");
    expect(sandbox?.path).toBeUndefined();
    const transport = new FakeTransport(() => ok(btoa("hello"), { contentType: "text/plain" }));
    const fetch = await new ClaudeFiles().download(transport, account, blob!);
    expect(fetch).toMatchObject({ kind: "fetched", contentType: "text/plain" });
    expect(transport.sent[0]).toMatchObject({ url: "https://claude.ai/api/organizations/org-9/files/blob-1/contents", binary: true });
    expect(await new ClaudeFiles().download(transport, account, sandbox!)).toMatchObject({ kind: "not-fetched" });
  });
});

describe("ChatGPT attachments", () => {
  const body = { mapping: {
    b: { message: { metadata: { attachments: [{ id: "file-1", name: "second name" }] } } },
    a: { message: { metadata: { attachments: [{ id: "file-1", name: "plot.png", mime_type: "image/png", size: 5 }, { name: "no id" }] } } },
    c: { message: null },
  } };

  it("lists each file once, named where the sorted mapping first mentions it", () => {
    expect(new ChatgptFiles().attachments("conv", body)).toEqual([
      { id: "file-1", conversation: "conv", name: "plot.png", mediaType: "image/png", size: 5 },
    ]);
    expect(new ChatgptFiles().attachments("conv", { mapping: null })).toEqual([]);
  });

  it("follows the signed link only over https, and without cookies off the site", () => {
    expect(signed("/files/x")).toEqual({ url: "https://chatgpt.com/files/x", binary: true });
    expect(signed("https://chatgpt.com/y")).toEqual({ url: "https://chatgpt.com/y", binary: true });
    expect(signed("https://files.example.test/z")).toEqual({ url: "https://files.example.test/z", binary: true, anonymous: true });
    expect(signed("//evil.test/x")).toBeNull();
    expect(signed("http://plain.test/x")).toBeNull();
  });

  it("downloads in two requests", async () => {
    const file = { id: "file-1", conversation: "conv" };
    const transport = new FakeTransport((request) => request.url.includes("/files/download/")
      ? ok({ download_url: "https://files.example.test/z" })
      : ok(btoa("\x89PNG"), { contentType: "multipart/form-data" }));
    const fetch = await new ChatgptFiles().download(transport, account, file);
    expect(fetch.kind).toBe("fetched");
    expect(transport.sent.map((request) => [request.headers, request.anonymous])).toEqual([["chatgpt-bearer", undefined], [undefined, true]]);
    expect(transport.sent[0]?.url).toBe("https://chatgpt.com/backend-api/files/download/file-1?conversation_id=conv&inline=false");
  });

  it("records what cannot be fetched, and retries what might be", async () => {
    const file = { id: "f", conversation: "c" };
    const answer = async (first: unknown, second?: ReturnType<typeof status> | "throw") => {
      let call = 0;
      const transport = {
        send: () => {
          call += 1;
          if (call === 1) return typeof first === "number" ? Promise.resolve(status(first)) : Promise.resolve(ok(first as object));
          return second === "throw" ? Promise.reject(new Error("x")) : Promise.resolve(second ?? status(0));
        },
      };
      return new ChatgptFiles().download(transport, account, file);
    };
    expect(await answer({})).toMatchObject({ kind: "not-fetched", reason: "ChatGPT gave no download link" });
    expect(await answer({ download_url: "ftp://x" })).toMatchObject({ kind: "not-fetched" });
    expect(await answer({ download_url: "https://h.test/x" })).toMatchObject({ kind: "not-fetched", reason: "the file host did not let the web view read it" });
    expect(await answer({ download_url: "https://h.test/x" }, "throw")).toEqual({ kind: "retry", pause: true });
    expect(await answer({ download_url: "https://h.test/x" }, status(404))).toMatchObject({ kind: "not-fetched" });
    expect(await answer(404)).toMatchObject({ kind: "not-fetched" });
    expect(await answer("not json")).toEqual({ kind: "retry", pause: false });
  });
});

describe("file requests", () => {
  it("classify statuses as the desktop app does", async () => {
    expect(classify(status(200)).kind).toBe("ok");
    expect(() => classify(status(401))).toThrow(expect.objectContaining({ kind: "signed-out" }) as Error);
    expect(() => classify(status(429, 9))).toThrow(expect.objectContaining({ kind: "throttled", retryAfter: 9 }) as Error);
    expect(classify(status(410))).toMatchObject({ fetch: { kind: "not-fetched" } });
    for (const code of [0, 403, 503]) expect(classify(status(code))).toEqual({ kind: "done", fetch: { kind: "retry", pause: true } });
    expect(classify(status(418))).toEqual({ kind: "done", fetch: { kind: "retry", pause: false } });
    expect(await sendFile({ send: () => Promise.reject(new Error("gone")) }, { url: "x" })).toEqual({ kind: "done", fetch: { kind: "retry", pause: true } });
    expect(fetched(ok("%%%"))).toEqual({ kind: "retry", pause: false });
  });

  it("wait longer after each failure and give a file up", () => {
    const now = Date.UTC(2026, 11, 1);
    let current = retried({ kind: "pending" }, now);
    const waits: number[] = [];
    while (current.kind === "failed") {
      expect(isDue(current, now)).toBe(false);
      expect(isDue(current, current.retryAt)).toBe(true);
      waits.push((current.retryAt - now) / 3_600_000);
      current = retried(current, now);
    }
    expect(waits).toEqual([1, 2, 4, 8]);
    expect(current).toEqual({ kind: "notFetched", reason: "failed 5 times" });
    expect(isDue({ kind: "fetched" }, now)).toBe(false);
  });

  it("name a file's type from the answer, the listing, then the bytes", () => {
    expect(mediaType("image/png", "image/jpeg", new Uint8Array())).toBe("image/png");
    expect(mediaType("application/octet-stream", "application/pdf", new Uint8Array())).toBe("application/pdf");
    expect(mediaType("application/octet-stream", undefined, new Uint8Array())).toBe("application/octet-stream");
    expect(mediaType(null, undefined, new Uint8Array())).toBeNull();
    expect(mediaType("multipart/form-data", undefined, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(mediaType(null, "multipart/form-data", new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
    expect(mediaType("multipart/form-data", undefined, new TextEncoder().encode("plain words"))).toBe("application/octet-stream");
    expect(sniffed(new TextEncoder().encode("RIFF1234WEBPVP8"))).toBe("image/webp");
    expect(sniffed(new TextEncoder().encode("GIF89a"))).toBe("image/gif");
  });
});
