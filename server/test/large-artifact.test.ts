import { describe, expect, it } from "vitest";
import { SecretScanner } from "../src/ingest/detection.js";
import { MultipartUpload, type MultipartPort } from "../src/ingest/object-upload.js";
import { SECRET_PATTERNS } from "../src/redaction.js";

it.each(["\n", "\r\n"])("keeps Unicode offsets, masks and custom matches across JSONL chunks (%j)", (newline) => {
  const key = ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_");
  const rows = [
    { text: "📂" + key },
    { text: "x".repeat(2 * 1024 * 1024) + " end" },
    { text: "start " + key },
  ];
  const bytes = Buffer.from(rows.map((row) => JSON.stringify(row)).join(newline));
  const scanner = new SecretScanner();
  const whole = scanner.scan(bytes);
  expect(whole).toHaveLength(2);
  expect(scanner.scanJsonLines(bytes, SECRET_PATTERNS)).toEqual(whole);
  const hits = scanner.scanJsonLines(bytes, [{ kind: "custom", expression: /end.*\r?\n.*start/g }]);
  expect(hits).toHaveLength(1);
});

describe("an upload written in parts", () => {
  /** An S3 API that records what it was asked to do. */
  function recorder() {
    const calls: string[] = [];
    const parts = new Map<number, Buffer>();
    let object: Buffer | null = null;
    const port: MultipartPort = {
      putObject: (input) => { calls.push(`put ${input.body.byteLength}`); object = Buffer.from(input.body); return Promise.resolve(); },
      createMultipartUpload: () => { calls.push("create"); return Promise.resolve("upload-1"); },
      uploadPart: (input) => { calls.push(`part ${input.partNumber} ${input.body.byteLength}`); parts.set(input.partNumber, Buffer.from(input.body)); return Promise.resolve(`etag-${input.partNumber}`); },
      completeMultipartUpload: (input) => {
        calls.push(`complete ${input.parts.map((part) => part.etag).join(",")}`);
        object = Buffer.concat(input.parts.map((part) => parts.get(part.partNumber)!));
        return Promise.resolve();
      },
      abortMultipartUpload: () => { calls.push("abort"); return Promise.resolve(); },
    };
    return { port, calls, object: () => object };
  }
  const target = { bucket: "b", key: "k", contentType: "application/octet-stream" };

  it("sends a part each time one fills and the rest at the end", async () => {
    const { port, calls, object } = recorder();
    const upload = new MultipartUpload(port, target, 10);
    for (const chunk of ["abcd", "efgh", "ijkl", "mnop", "qrstuvwxyz", "!"]) await upload.write(Buffer.from(chunk));
    await upload.complete();
    expect(calls).toEqual(["create", "part 1 12", "part 2 14", "part 3 1", "complete etag-1,etag-2,etag-3"]);
    expect(object()?.toString()).toBe("abcdefghijklmnopqrstuvwxyz!");
  });

  it("writes an object smaller than a part with one PUT", async () => {
    const { port, calls } = recorder();
    const upload = new MultipartUpload(port, target, 10);
    await upload.write(Buffer.from("small"));
    await upload.complete();
    expect(calls).toEqual(["put 5"]);
  });

  it("leaves nothing behind when aborted", async () => {
    const { port, calls, object } = recorder();
    const upload = new MultipartUpload(port, target, 4);
    await upload.write(Buffer.from("abcdef"));
    await upload.abort();
    expect(calls).toEqual(["create", "part 1 6", "abort"]);
    expect(object()).toBeNull();
    const small = new MultipartUpload(port, target, 100);
    await small.write(Buffer.from("x"));
    await small.abort();
    expect(calls.at(-1)).toBe("abort");
  });
});