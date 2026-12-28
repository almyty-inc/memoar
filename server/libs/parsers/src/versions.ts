/**
 * The version each parser stamps on what it parses, in one place.
 *
 * A session records the parser that produced it in its native provenance entry
 * as `<source>:<format>:<semver>`. Bumping the semver here is how a deploy
 * tells `reprocess --stale-parser` which archived sessions an older parser
 * wrote and should be parsed again.
 *
 * claude-code 0.5.0, codex and antigravity-cli 0.4.0 (#26 had taken 0.3.0 for
 * line-by-line reading), and 0.3.0 for the rest: the parse keeps tool output,
 * thinking text, redacted and encrypted reasoning, images and documents, and
 * the system, compaction and summary records it used to drop.
 *
 * 2026-11-26: codex 0.5.0 records the model of each turn from `turn_context`.
 * opencode and kilo 0.4.0 read opencode's v2 tables and Kilo's `kilo.db`.
 * copilot 0.4.0 replays every VS Code log write and reads the CLI's
 * `events.jsonl`. cursor 0.4.0 dates and attributes each bubble on its own.
 * crush and goose 0.4.0 name the session's models, goose from
 * `model_config_json`.
 *
 * Later on 2026-11-26, every parser but the canonical bundle's, one minor up:
 * the seed's workspace is no longer the captured file's path but
 * `NO_WORKSPACE`, so any session parsed without a working directory has to be
 * parsed again to drop the file path. Besides that, claude-code, codex,
 * antigravity-cli, cursor, zed, opencode and kilo read the token usage their
 * source records, codex and zed read the working directory, and claude-code
 * takes it from any line that has one.
 *
 * 2026-12-07: claude-code 0.7.0 dates a line without a timestamp (a `summary`)
 * from its neighbours instead of the capture, and records lineage: a
 * `derived-from` parent and a transcript that opens with the carried-over
 * summary of an earlier one. codex 0.7.0 marks sub-agent rollouts, such as
 * the approval reviewer, with the conversation that spawned them.
 */
export const PARSER_VERSIONS: Readonly<Record<string, string>> = {
  "claude-code": "claude-code:v1:0.7.0",
  codex: "codex:rollout-v1:0.7.0",
  "antigravity-cli": "antigravity-cli:v1:0.5.0",
  cursor: "cursor:v3:0.5.0",
  goose: "goose:v1:0.5.0",
  crush: "crush:v1:0.5.0",
  zed: "zed:v1:0.4.0",
  opencode: "opencode:v1:0.5.0",
  copilot: "copilot:v1:0.5.0",
  kilo: "kilo:v1:0.5.0",
  roo: "roo:v1:0.4.0",
  "chatgpt-export": "chatgpt-export:2026-08:0.5.0",
  "cass-export": "cass-export:2026-08:0.4.0",
  // 2026-12-07: account sync. One conversation per artifact, as the site
  // answered it.
  "chatgpt-web": "chatgpt-web:2026-12:0.2.0",
  "claude-web": "claude-web:2026-12:0.1.0",
  // 2026-12-28: account sync from open-source exporters' shapes, not yet
  // checked against a real account.
  "perplexity-web": "perplexity-web:2026-12:0.1.0",
  "grok-web": "grok-web:2026-12:0.1.0",
  "lechat-web": "lechat-web:2026-12:0.1.0",
  "deepseek-web": "deepseek-web:2026-12:0.1.0",
  "qwen-web": "qwen-web:2026-12:0.1.0",
  "kimi-web": "kimi-web:2026-12:0.1.0",
  "zai-web": "zai-web:2026-12:0.1.0",
  "gemini-web": "gemini-web:2026-12:0.1.0",
  "copilot-web": "copilot-web:2026-12:0.1.0",
  "m365copilot-web": "m365copilot-web:2026-12:0.1.0",
};

export function parserVersion(source: string): string {
  const version = PARSER_VERSIONS[source];
  if (!version) throw new Error(`no parser version is declared for ${source}`);
  return version;
}

function semver(value: string): number[] | null {
  const match = /:(\d+)\.(\d+)\.(\d+)$/u.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * Whether a recorded parser version is older than the one deployed.
 *
 * A session still marked `pending`, or stamped by a version this build does not
 * know how to compare, counts as stale: parsing it again is the safe answer. A
 * source with no declared version (an uploaded canonical bundle) never is.
 */
export function isStaleParserVersion(recorded: string | null | undefined, source: string): boolean {
  const current = PARSER_VERSIONS[source];
  if (!current) return false;
  if (!recorded) return true;
  if (recorded === current) return false;
  const [have, want] = [semver(recorded), semver(current)];
  if (!have || !want || !recorded.startsWith(current.slice(0, current.lastIndexOf(":") + 1))) return true;
  for (let index = 0; index < 3; index += 1) {
    if (have[index]! !== want[index]!) return have[index]! < want[index]!;
  }
  return false;
}
