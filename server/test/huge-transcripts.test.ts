import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ParserRegistry, type SessionSeed } from "../libs/parsers/src/index.js";
import { FormatDetector, SecretScanner } from "../src/ingest/detection.js";
import { parseStreamed } from "../src/ingest/stream-parse.js";
import { SECRET_PATTERNS } from "../src/redaction.js";
import { writeLargeClaudeTranscript, writeLargeCodexRollout } from "./helpers/large-transcripts.js";

/*
  Half-gigabyte transcripts, end to end through detection, the secret scan and
  the parse, with the memory they take measured.

  The real transcripts this was written for are 382 MB of Claude Code and
  548 MB of Codex. Read whole, the worker held the bytes, every parsed line and
  the session at once and peaked near three times the file. Streamed, the
  bytes pass one chunk at a time, so Buffer memory stays flat whatever the file
  size, and what grows is the session.

  Each run writes a file of its own size to the temp directory and takes about
  a minute, so it is opt-in: MEMOAR_TEST_HUGE=1. MEMOAR_TEST_HUGE_MB sets the
  size (default 512).
*/

const enabled = process.env.MEMOAR_TEST_HUGE === "1";
const suite = enabled ? describe : describe.skip;
const MIB = 1024 * 1024;
const SIZE = Number(process.env.MEMOAR_TEST_HUGE_MB ?? 512) * MIB;

const seed = (format: { source: string; version: string }): SessionSeed => ({
  id: "0191cafe-0000-7000-8000-000000000c01",
  source: { vendor: format.source, tool: format.source, version: format.version, machineId: "0191cafe-0000-7000-8000-000000000c02", nativeSessionId: "path:m:/huge.jsonl" },
  workspace: { path: "/memoar/no-workspace" },
  createdAt: "2026-11-25T09:00:00.000Z",
  updatedAt: "2026-11-25T09:00:00.000Z",
  title: "imported",
  models: [],
  tokenTotals: { input: 0, output: 0 },
  provenance: [],
  visibility: { scope: "private", ownerId: "0191cafe-0000-7000-8000-000000000c03" },
});

suite("a transcript of half a gigabyte", () => {
  let directory = "";
  afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

  it.each([
    ["claude-code", writeLargeClaudeTranscript],
    ["codex", writeLargeCodexRollout],
  ] as const)("parses %s as it streams, holding a chunk of the bytes at a time", async (source, write) => {
    directory ||= await mkdtemp(join(tmpdir(), "memoar-huge-"));
    const path = join(directory, `${source}.jsonl`);
    const size = write(path, { targetBytes: SIZE, seed: `huge-${source}` });
    const before = process.memoryUsage();
    let buffers = 0;
    let heap = 0;
    // Called every 16 MiB read: a sample of the memory the parse holds.
    const sample = (): number => {
      const now = process.memoryUsage();
      buffers = Math.max(buffers, now.arrayBuffers);
      heap = Math.max(heap, now.heapUsed);
      return now.heapUsed;
    };
    const streamed = await parseStreamed(createReadStream(path, { highWaterMark: 256 * 1024 }), {
      source, detector: new FormatDetector(), parsers: new ParserRegistry(), scanner: new SecretScanner(), patterns: SECRET_PATTERNS, seed, heapUsed: sample,
    });
    expect(streamed?.result.kind).toBe("parsed");
    expect(streamed?.findings.length).toBeGreaterThan(0);
    const turns = streamed?.result.kind === "parsed" ? streamed.result.sessions[0]!.turns.length : 0;
    console.info(`${source}: ${Math.round(size / MIB)} MiB, ${turns} turns, peak heap ${Math.round(heap / MIB)} MiB, peak ArrayBuffers ${Math.round(buffers / MIB)} MiB, max RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`);
    // The bytes are never held whole: Buffer memory stays within a few chunks
    // and the longest line (4 MiB here), far under the file.
    expect(buffers - before.arrayBuffers).toBeLessThan(64 * MIB);
    expect(size).toBeGreaterThan(SIZE);
  }, 600_000);
});
