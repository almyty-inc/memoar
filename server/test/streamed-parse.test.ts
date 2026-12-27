import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ParserRegistry, type SessionSeed } from "../libs/parsers/src/index.js";
import type { TenantContext } from "../src/archive-store.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { readArtifact } from "../src/ingest/artifact-read.js";
import { FormatDetector, SecretScanner } from "../src/ingest/detection.js";
import { IngestPipeline, MemoryObjectStorage } from "../src/ingest.js";
import { WHOLE_PARSE_BYTES } from "../src/ingest/limits.js";
import { parseStreamed, parsesStreamed, STREAM_PARSE_BYTES, type StreamParseInput } from "../src/ingest/stream-parse.js";
import { SECRET_PATTERNS } from "../src/redaction.js";
import { syntheticClaudeTranscript } from "./helpers/claude-transcript.js";
import { syntheticKey } from "./helpers/large-transcripts.js";

const FIXTURES = resolve(process.cwd(), "../contracts/fixtures");

const seed = (format: { source: string; version: string }): SessionSeed => ({
  id: "0191cafe-0000-7000-8000-000000000a01",
  source: { vendor: format.source, tool: format.source, version: format.version, machineId: "0191cafe-0000-7000-8000-000000000a02", nativeSessionId: "path:m:/x.jsonl" },
  workspace: { path: "/memoar/no-workspace" },
  createdAt: "2026-11-25T09:00:00.000Z",
  updatedAt: "2026-11-25T09:00:00.000Z",
  title: "imported",
  models: [],
  tokenTotals: { input: 0, output: 0 },
  provenance: [],
  visibility: { scope: "private", ownerId: "0191cafe-0000-7000-8000-000000000a03" },
});

function* chunked(bytes: Uint8Array, size: number): Generator<Uint8Array> {
  for (let start = 0; start < bytes.length; start += size) yield bytes.subarray(start, start + size);
}

function input(source: string, extra: Partial<StreamParseInput> = {}): StreamParseInput {
  return { source, detector: new FormatDetector(), parsers: new ParserRegistry(), scanner: new SecretScanner(), patterns: SECRET_PATTERNS, seed, ...extra };
}

/** What the worker did before: the whole artifact, detected and parsed in memory. */
function whole(source: string, bytes: Uint8Array) {
  const format = new FormatDetector().detect(source, bytes);
  return new ParserRegistry().parse({ source: format.source, version: format.version, raw: bytes, seed: seed(format) });
}

async function fixtureFiles(source: string, version: string): Promise<string[]> {
  const cases = await readdir(resolve(FIXTURES, source, version));
  return cases.map((name) => resolve(FIXTURES, source, version, name, "input", "session.jsonl"));
}

describe("a transcript parsed as it streams", () => {
  it.each([["claude-code", "v1"], ["codex", "rollout-v1"]])("reads every %s fixture to the same result as the whole file", async (source, version) => {
    for (const file of await fixtureFiles(source, version)) {
      const bytes = await readFile(file);
      for (const size of [7, 4096]) {
        const streamed = await parseStreamed(chunked(bytes, size), input(source));
        expect(streamed?.format, file).toEqual({ source, version });
        expect(streamed?.result, `${file} in ${size}-byte chunks`).toEqual({ ...whole(source, bytes), ...(streamed?.result.kind === "unknown" ? { raw: new Uint8Array(0) } : {}) });
      }
    }
  });

  it("finds the secrets the whole-file scan finds, at the same offsets", async () => {
    const transcript = syntheticClaudeTranscript({ targetBytes: 3 * 1024 * 1024, seed: "stream-secrets" });
    const leak = JSON.stringify({ type: "user", uuid: "0191cafe-0000-7000-8000-000000000a09", message: { role: "user", content: `📂 deploy with token=${syntheticKey(7)}` } });
    const bytes = Buffer.concat([transcript, Buffer.from(`${leak}\r\n`), transcript.subarray(0, 4096 * 64)]);
    const streamed = await parseStreamed(chunked(bytes, 65_536), input("claude-code"));
    const expected = new SecretScanner().scanJsonLines(bytes, SECRET_PATTERNS);
    expect(expected.length).toBeGreaterThan(0);
    expect(streamed?.findings).toEqual(expected);
  });

  it("hands back nothing for a format without a line parser, so the caller reads it whole", async () => {
    const bytes = await readFile((await fixtureFiles("claude-code", "v1"))[0]!);
    expect(await parseStreamed(chunked(bytes, 1024), input("claude-code@v9"))).toBeNull();
  });

  it("says the transcript is empty when it is", async () => {
    const streamed = await parseStreamed(chunked(new Uint8Array(0), 16), input("claude-code@v1"));
    expect(streamed?.result).toMatchObject({ kind: "unknown", diagnostic: "claude-code v1 found no lines at all: the artifact is empty" });
  });

  it("stops with a reason when the session outgrows the heap budget", async () => {
    // Just past one heap check, which comes every 16 MiB read.
    const bytes = syntheticClaudeTranscript({ targetBytes: 17 * 1024 * 1024, seed: "stream-budget", toolOutputBytes: 64_000 });
    await expect(parseStreamed(chunked(bytes, 1024 * 1024), input("claude-code", { heapBudgetBytes: 100, heapUsed: () => 200 })))
      .rejects.toThrow(/^session_too_large: /u);
  }, 60_000);

  it("streams only large Claude Code and Codex artifacts", () => {
    expect(parsesStreamed("claude-code", STREAM_PARSE_BYTES + 1)).toBe(true);
    expect(parsesStreamed("codex@rollout-v1", STREAM_PARSE_BYTES + 1)).toBe(true);
    expect(parsesStreamed("claude-code", STREAM_PARSE_BYTES)).toBe(false);
    expect(parsesStreamed("copilot", STREAM_PARSE_BYTES * 2)).toBe(false);
  });

  it("keeps a format parsed whole unread past the whole-parse limit, with a reason", async () => {
    const get = vi.fn(() => Promise.reject(new Error("must not be read")));
    const read = await readArtifact(
      { objects: { get, put: () => Promise.resolve(), signedDownloadUrl: () => Promise.resolve(""), health: () => Promise.resolve() }, parsers: new ParserRegistry(), detector: new FormatDetector(), scanner: new SecretScanner() },
      {
        id: "0191cafe-0000-7000-8000-000000000a10", tenantId: "0191cafe-0000-7000-8000-000000000a11", sessionIds: [], sha256: "a".repeat(64),
        size: WHOLE_PARSE_BYTES + 1, objectKey: "k", status: "stored", source: "copilot", sourcePath: "/x.json", capturedAt: "2026-11-25T09:00:00.000Z", diagnostic: null,
      },
      seed,
      () => Promise.resolve(SECRET_PATTERNS),
    );
    expect(get).not.toHaveBeenCalled();
    expect(read.result).toMatchObject({ kind: "unknown", diagnostic: expect.stringMatching(/parsed whole up to\. The bytes are kept\.$/u) as unknown });
    expect(await read.findings()).toEqual([]);
  });
});

describe("the pipeline with a transcript over the streaming threshold", () => {
  const context: TenantContext = {
    tenantId: "0191cafe-0000-7000-8000-000000000b01",
    userId: "0191cafe-0000-7000-8000-000000000b02",
    scopes: ["ingest:write"],
    authType: "machine",
    machineId: "0191cafe-0000-7000-8000-000000000b03",
  };

  it("archives it without ever reading the object whole", async () => {
    const bytes = syntheticClaudeTranscript({ targetBytes: STREAM_PARSE_BYTES + 1024 * 1024, seed: "stream-pipeline", toolOutputBytes: 32_000 });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const store = new DevArchiveStore();
    const objects = new MemoryObjectStorage();
    const objectKey = `tenants/${context.tenantId}/raw/${sha256}`;
    await objects.put(objectKey, bytes);
    await store.saveRawArtifact(context, {
      id: "0191cafe-0000-7000-8000-000000000b04", tenantId: context.tenantId, sessionIds: [], sha256, size: bytes.byteLength,
      objectKey, status: "stored", source: "claude-code", sourcePath: "/home/dev/.claude/projects/x/large.jsonl",
      capturedAt: "2026-11-25T10:00:00.000Z", diagnostic: null,
    });
    const get = vi.spyOn(objects, "get");
    const outcome = await new IngestPipeline(store, objects).process(context, sha256);
    expect(get).not.toHaveBeenCalled();
    expect(outcome.status).toBe("parsed");
    const session = await store.getSession(context, outcome.sessionIds[0]!);
    // Every line of the synthetic transcript is a message, so one turn each.
    let lines = 0;
    for (let at = bytes.indexOf(0x0a); at >= 0; at = bytes.indexOf(0x0a, at + 1)) lines += 1;
    expect(session?.turns).toHaveLength(lines);
    expect(session?.workspace.path).toBe("/workspace/synthetic");
  }, 120_000);
});
