import { isRecord } from "./common.js";
import { eachLine } from "./line-splitter.js";
import type { JsonLinesCounts, JsonLinesSessionBuilder, ParseResult } from "./types.js";

/** What a JSONL read saw apart from the records themselves. */
export type JsonLinesCount = JsonLinesCounts;

/** What a JSONL read actually saw, so a refusal can say more than "not JSONL". */
export interface JsonLinesReport extends JsonLinesCount {
  /** The lines that were a JSON object, in file order. */
  records: Record<string, unknown>[];
}

const SAMPLE_LIMIT = 96;

/**
 * A short, printable stand-in for a line, safe to put in a diagnostic.
 *
 * Diagnostics are read by people and stored next to the artifact, so a sample
 * must not carry control characters, a decoder's replacement characters, or
 * enough of the line to amount to a copy of its content.
 */
export function sampleOf(line: string): string {
  const clipped = line.length > SAMPLE_LIMIT ? `${line.slice(0, SAMPLE_LIMIT)}…` : line;
  return clipped.replace(/[\p{Cc}\p{Cf}�]/gu, (char) => `\\x${char.codePointAt(0)!.toString(16).padStart(2, "0")}`);
}

/**
 * How much of an artifact has to be JSON before it counts as JSON lines.
 *
 * A transcript is a file of JSON lines, not a file that happens to contain one.
 * Real transcripts miss by a hair: the worst Claude Code transcript seen had 16
 * bad lines in 26,462, and the worst Codex rollout on the dev archive 22 in
 * 2,444. A tool-result dump that quotes a transcript read 0 of 216. Nothing
 * observed sits near a half, so the threshold does not need placing delicately.
 */
export const MIN_JSON_SHARE = 0.5;

/**
 * Reads lines as JSON objects one at a time and keeps count of the rest.
 *
 * The records are handed back, not kept, so a caller that turns each one into
 * turns and lets it go holds one record at a time however long the file is.
 */
export class JsonLinesTally implements JsonLinesCount {
  total = 0;
  invalid = 0;
  firstInvalid: JsonLinesCount["firstInvalid"] = null;
  binary = false;
  /** JSON objects read so far. */
  records = 0;

  /** The line as a JSON object, or null when it is blank or not one. */
  read(line: string, index: number): Record<string, unknown> | null {
    if (!line) return null;
    this.total += 1;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      this.note(index, error instanceof Error ? error.message : "not JSON", line);
      return null;
    }
    if (!isRecord(value)) {
      this.note(index, `a JSON ${Array.isArray(value) ? "array" : typeof value}, not an object`, line);
      return null;
    }
    this.records += 1;
    return value;
  }

  /** A line too long to read, counted as a line that could not be read. */
  overlong(index: number, bytes: number): void {
    this.total += 1;
    this.note(index, `line is ${bytes} bytes, over the per-line limit`, "");
  }

  /** Whether enough of what was read was JSON objects to call it JSON lines. */
  mostlyJson(): boolean {
    return this.records > 0 && this.total - this.invalid >= this.total * MIN_JSON_SHARE;
  }

  // The reason is sanitised too: V8 quotes the offending line back inside its
  // own message, so an unescaped byte would reach the diagnostic through it.
  private note(line: number, reason: string, text: string): void {
    this.invalid += 1;
    this.firstInvalid ??= { line, reason: sampleOf(reason), sample: sampleOf(text) };
  }
}

/**
 * Every JSON object the artifact holds, plus an account of what it could not
 * read.
 *
 * The `parseJsonLines` this replaced gave up on the whole artifact at the first
 * line that was not JSON. A 26,462-line transcript with 16 corrupt lines parsed as zero
 * turns — 71 MB of session lost over 0.06% of its lines. Reading line by line
 * keeps the 26,445 that were fine and lets the caller judge the remainder.
 *
 * Each line is decoded on its own, so a substring kept by JSON.parse cannot
 * retain a second, UTF-16 copy of a 250 MB transcript during the scan.
 */
export function readJsonLines(raw: Uint8Array): JsonLinesReport {
  const tally = new JsonLinesTally();
  const records: Record<string, unknown>[] = [];
  const splitter = eachLine(raw, {
    line: (text, index) => {
      const record = tally.read(text, index);
      if (record) records.push(record);
    },
  });
  return { records, total: tally.total, invalid: tally.invalid, firstInvalid: tally.firstInvalid, binary: splitter.binary };
}

/**
 * The records of an artifact that is mostly JSON lines, or null when it is not.
 *
 * For parsers that used the all-or-nothing `parseJsonLines` and so lost a
 * whole session to one line. Eight Codex rollouts on the dev archive, up to 48 MB each, were refused
 * as "requires session_meta followed by response_item events" while holding
 * both: a redaction pass in the capture agent before 2026-09-19 had eaten the
 * backslash off an escaped quote on 1 to 22 of their lines.
 */
export function mostlyJsonLines(raw: Uint8Array): Record<string, unknown>[] | null {
  const read = readJsonLines(raw);
  if (read.records.length === 0 || read.total - read.invalid < read.total * MIN_JSON_SHARE) return null;
  return read.records;
}

/**
 * Runs a line builder over bytes already in memory.
 *
 * The same builder reads a streamed artifact in the worker, so the parse of a
 * transcript does not depend on whether it arrived whole or in chunks.
 */
export function buildFromLines(builder: JsonLinesSessionBuilder, raw: Uint8Array): ParseResult {
  const tally = new JsonLinesTally();
  const splitter = eachLine(raw, {
    line: (text, index) => {
      const record = tally.read(text, index);
      if (record) builder.push(record);
    },
  });
  tally.binary = splitter.binary;
  return builder.finish(tally, raw);
}
