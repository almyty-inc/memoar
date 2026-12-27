import type { Session } from "../../canonical/src/generated.js";

export type SessionSeed = Omit<Session, "turns">;

/**
 * The workspace of a session whose source records none.
 *
 * The contract requires a non-empty path, and the seed used to fill it with
 * the path of the captured file, so 655 Antigravity sessions on dev showed
 * `…/brain/<id>/.system_generated/logs/transcript.jsonl` as their project. A
 * transcript file is not a working directory. This value is not a path on any
 * machine, and the clients show it as "No workspace". `/memoar/imports`, which
 * uploads were given before, means the same and is recognised too.
 */
export const NO_WORKSPACE = "/memoar/no-workspace";

/** Workspace paths that stand for "none recorded". */
export const NO_WORKSPACE_PATHS: readonly string[] = [NO_WORKSPACE, "/memoar/imports"];

export interface ParseRequest {
  source: string;
  version: string;
  raw: Uint8Array;
  seed: SessionSeed;
}

/**
 * A single artifact can hold zero, one, or many native sessions.
 *
 * `empty` is a file the parser read in full and found no conversation in, by
 * the tool's own structure: a Copilot panel whose `requests` is `[]`, a Codex
 * guardian thread holding only an encrypted compaction. It is a terminal,
 * expected outcome, where `unknown` is bytes the parser could not read and a
 * later parser might. Only `unknown` means capture or a parser is wrong.
 */
export type ParseResult =
  | { kind: "parsed"; parser: string; sessions: Session[] }
  | { kind: "empty"; parser: string; diagnostic: string }
  | { kind: "unknown"; diagnostic: string; raw: Uint8Array };

export interface VersionedParser {
  readonly source: string;
  readonly versions: readonly string[];
  parse(request: ParseRequest): ParseResult;
}

/** What a JSON lines read counted besides the records it handed over. */
export interface JsonLinesCounts {
  total: number;
  invalid: number;
  firstInvalid: { line: number; reason: string; sample: string } | null;
  binary: boolean;
}

/**
 * Builds sessions from the records of a JSON lines file, handed over one at a
 * time in file order. A record is not kept once `push` returns, unless the
 * builder keeps it, so a builder holds what it makes of the file rather than
 * the file.
 */
export interface JsonLinesSessionBuilder {
  push(record: Record<string, unknown>): void;
  /** `raw` is the artifact when it is in memory, and empty when it was streamed. */
  finish(read: JsonLinesCounts, raw: Uint8Array): ParseResult;
}

/** A parser whose format is JSON lines and which can read it one line at a time. */
export interface LineParser extends VersionedParser {
  builder(seed: SessionSeed): JsonLinesSessionBuilder;
}

export function isLineParser(parser: VersionedParser): parser is LineParser {
  return typeof (parser as Partial<LineParser>).builder === "function";
}
