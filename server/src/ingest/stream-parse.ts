import { getHeapStatistics } from "node:v8";
import { JsonLinesTally, LineSplitter, type ParserRegistry, type ParseResult, type SessionSeed } from "../../libs/parsers/src/index.js";
import type { SecretPattern } from "../redaction.js";
import type { FormatDetector, SecretFinding, SecretScanner } from "./detection.js";
import { PREFIX_DETECTED_SOURCES, SNIFF_BYTES } from "./format-detection.js";
import type { ByteChunks } from "./object-storage.js";

const MIB = 1024 * 1024;

/**
 * Claude Code and Codex artifacts larger than this are parsed as they stream
 * from storage instead of being read whole first.
 *
 * Read whole, a transcript was in memory three times at once: the bytes, every
 * line parsed into an object, and the session made from them. A 550 MB
 * transcript peaked at 1.5 GB of RSS that way, and the worker's limit is 2 GiB.
 * Streamed, the bytes are held one chunk and one line at a time and each record
 * is let go once it is a turn, so what is left is the session.
 */
export const STREAM_PARSE_BYTES = 64 * MIB;

/**
 * The longest line a streamed parse will collect. A longer one is counted as a
 * line that could not be read and its bytes are dropped as they pass, so one
 * runaway line cannot hold the worker's memory hostage. Real lines carrying a
 * pasted image or a whole file run to a few megabytes.
 */
export const MAX_LINE_BYTES = 64 * MIB;

/** Whether an artifact of this source and size is parsed as it streams. */
export function parsesStreamed(source: string, size: number): boolean {
  return PREFIX_DETECTED_SOURCES.has(source.split("@", 1)[0]!) && size > STREAM_PARSE_BYTES;
}

export interface StreamedParse {
  format: { source: string; version: string };
  result: ParseResult;
  findings: SecretFinding[];
}

export interface StreamParseInput {
  source: string;
  detector: FormatDetector;
  parsers: ParserRegistry;
  scanner: SecretScanner;
  patterns: readonly SecretPattern[];
  seed(format: { source: string; version: string }): SessionSeed;
  /** How much heap the session may grow into while it is read. Defaults to `heapBudget()`. */
  heapBudgetBytes?: number;
  /** The heap in use now. Defaults to the process's own. */
  heapUsed?: () => number;
}

/**
 * The share of the heap a session being read may fill.
 *
 * Streaming bounds what the read holds, but the session it makes is held
 * whole until it is saved, and saving it needs room of its own. A transcript
 * whose every byte is kept as turn text makes a session about as large as the
 * file, so past this share the parse stops with a reason instead of the worker
 * dying of an out-of-memory error and taking every other job with it.
 */
const HEAP_SHARE = 0.7;

export function heapBudget(): number {
  return Math.floor(getHeapStatistics().heap_size_limit * HEAP_SHARE);
}

/** How often, in bytes read, the heap is checked against the budget. */
const HEAP_CHECK_BYTES = 16 * MIB;

/**
 * Detects, scans and parses a JSON lines artifact in one pass over its chunks.
 *
 * The format is read from the first `SNIFF_BYTES`, which is all detection of
 * these sources ever looks at. Null when the detected format has no line
 * parser, so the caller can read the artifact whole as before. Leaving the
 * loop early ends the underlying stream.
 */
export async function parseStreamed(chunks: ByteChunks, input: StreamParseInput): Promise<StreamedParse | null> {
  const budget = input.heapBudgetBytes ?? heapBudget();
  const heapUsed = input.heapUsed ?? (() => process.memoryUsage().heapUsed);
  const prefix: Uint8Array[] = [];
  let prefixBytes = 0;
  let unchecked = 0;
  let reader: LineReader | null = null;
  for await (const chunk of chunks) {
    unchecked += chunk.byteLength;
    if (unchecked >= HEAP_CHECK_BYTES) {
      unchecked = 0;
      const used = heapUsed();
      if (used > budget) {
        throw new Error(`session_too_large: reading this transcript took the heap to ${Math.round(used / MIB)} MiB, past the ${Math.round(budget / MIB)} MiB budget. Give the worker more heap (NODE_OPTIONS=--max-old-space-size) and reprocess it.`);
      }
    }
    if (reader) {
      reader.push(chunk);
      continue;
    }
    prefix.push(chunk);
    prefixBytes += chunk.byteLength;
    if (prefixBytes < SNIFF_BYTES) continue;
    reader = openReader(Buffer.concat(prefix, prefixBytes), input);
    if (!reader) return null;
  }
  reader ??= openReader(Buffer.concat(prefix, prefixBytes), input);
  return reader ? reader.finish() : null;
}

interface LineReader {
  push(chunk: Uint8Array): void;
  finish(): StreamedParse;
}

/** Detects the format from the bytes read so far and starts reading lines, prefix first. */
function openReader(head: Buffer, input: StreamParseInput): LineReader | null {
  const format = input.detector.detect(input.source, head.subarray(0, SNIFF_BYTES));
  const builder = input.parsers.lines(format.source, format.version, input.seed(format));
  if (!builder) return null;
  const scan = input.scanner.lineScan(input.patterns);
  const tally = new JsonLinesTally();
  const splitter = new LineSplitter({
    line: (text, index, terminator) => {
      scan.line(text, terminator);
      const record = tally.read(text, index);
      if (record) builder.push(record);
    },
    overlong: (index, bytes) => {
      tally.overlong(index, bytes);
      // Bytes, not characters: the line was never decoded. Exact for ASCII,
      // and later offsets only shift for a line nobody can read anyway.
      scan.skip(bytes + 1);
    },
  }, MAX_LINE_BYTES);
  splitter.push(head);
  return {
    push: (chunk) => splitter.push(chunk),
    finish: () => {
      splitter.end();
      tally.binary = splitter.binary;
      return { format, result: builder.finish(tally, new Uint8Array(0)), findings: scan.findings };
    },
  };
}