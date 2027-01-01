/**
 * What gets masked before upload, the capture agent's `redaction.rs`.
 *
 * Three switches, the same as the desktop app's `redaction` configuration:
 * credentials from the shared catalogue, email addresses, and home directory
 * paths. The rules and their replacements are the agent's, written so V8
 * reads them as Rust's `regex` crate does: Unicode `\w`, `\s` and `\b` are
 * spelled out as the Unicode classes Rust uses, because V8 reads those
 * shorthands as ASCII. `test/masking-golden.test.ts` and the agent's
 * `redaction_golden` test hold both sides to one fixture.
 */
import { maskSecrets } from "./secrets.js";

export interface RedactionConfig {
  secrets: boolean;
  emailAddresses: boolean;
  homePaths: boolean;
}

export const NO_MASKS: RedactionConfig = { secrets: false, emailAddresses: false, homePaths: false };

export function masksEnabled(config: RedactionConfig): boolean {
  return config.secrets || config.emailAddresses || config.homePaths;
}

/** Rust's Unicode word character: `\w` without `(?-u)`. */
const WORD = String.raw`[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}]`;
const WORD_CLASS_BODY = String.raw`\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}`;
/** Rust's Unicode `\b`. */
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
const EMAIL = new RegExp(`${BOUNDARY}[A-Za-z0-9.!#$%&'*+/=?^_\`{|}~-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}${BOUNDARY}`, "gu");

const PATH_RULES: [RegExp, string][] = [
  // Backslash excluded: a path inside a JSON string is followed by `\"`.
  [new RegExp(String.raw`/(?:Users|home)/[^/\p{White_Space}"'\\]+`, "gu"), "/home/[REDACTED_USER]"],
  // Claude flattens absolute project paths into directory names.
  [new RegExp(String.raw`-(?:Users|home)-[${WORD_CLASS_BODY}.-]+`, "gu"), "[REDACTED_PROJECT]"],
  [new RegExp(String.raw`%2F(?:Users|home)%2F[${WORD_CLASS_BODY}.-]+`, "giu"), "%2Fhome%2F[REDACTED_USER]"],
  [new RegExp(String.raw`[A-Z]:\\Users\\[^\\\p{White_Space}"']+`, "giu"), "C:\\Users\\[REDACTED_USER]"],
];

type Window = [offset: number, text: string];

const SEPARATORS = new Set([..."\",:;<>()[]", " ", "\t", "\n", "\f", "\r"]);

/**
 * Only runs containing '@' can match. Whole runs are kept, so boundaries and
 * greedy matches are what a scan over the whole text finds.
 */
export function emailWindows(text: string): Window[] {
  const windows: Window[] = [];
  let end = 0;
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    if (at < end) continue;
    let start = end;
    for (let back = at - 1; back >= end; back -= 1) {
      if (SEPARATORS.has(text[back] ?? "")) { start = back + 1; break; }
    }
    end = text.length;
    for (let forward = at; forward < text.length; forward += 1) {
      if (SEPARATORS.has(text[forward] ?? "")) { end = forward; break; }
    }
    windows.push([start, text.slice(start, end)]);
  }
  return windows;
}

const HEX = /^[0-9A-Fa-f]{4}$/u;

/** Replaces `regex`'s matches inside each window, keeping a JSON escape letter before a match. */
export function maskRuns(text: string, regex: RegExp, marker: string, windows: Window[]): [string, number] | null {
  let out = "";
  let last = 0;
  let count = 0;
  for (const [offset, window] of windows) {
    regex.lastIndex = 0;
    for (const found of window.matchAll(regex)) {
      const start = offset + found.index;
      let escapes = 0;
      for (let back = start - 1; back >= 0 && text[back] === "\\"; back -= 1) escapes += 1;
      const value = found[0];
      let keep = 0;
      if (escapes % 2 === 1 && /^[nrtfb]/u.test(value)) keep = 1;
      else if (escapes % 2 === 1 && value[0] === "u" && HEX.test(value.slice(1, 5))) keep = 5;
      out += text.slice(last, start + keep) + marker;
      last = start + value.length;
      count += 1;
    }
  }
  return count === 0 ? null : [out + text.slice(last), count];
}

/** Masks a text as the capture agent's `redact_bytes` masks valid UTF-8. */
export function redactText(input: string, config: RedactionConfig): { text: string; replacements: number } {
  let text = input;
  let replacements = 0;
  if (config.secrets) ({ text, replacements } = maskSecrets(text));
  if (config.emailAddresses) {
    const masked = maskRuns(text, EMAIL, "[REDACTED_EMAIL]", emailWindows(text));
    if (masked) { text = masked[0]; replacements += masked[1]; }
  }
  if (config.homePaths) {
    for (const [regex, value] of PATH_RULES) {
      const masked = maskRuns(text, regex, value, [[0, text]]);
      if (masked) { text = masked[0]; replacements += masked[1]; }
    }
  }
  return { text, replacements };
}
