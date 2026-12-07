import { TaskHistoryParser } from "./task-history.js";
import { AntigravityCliV1Parser } from "./antigravity-cli.js";
import { CanonicalBundleParser } from "./canonical-bundle.js";
import { CassExportParser } from "./cass-export.js";
import { ChatgptExportParser } from "./chatgpt-export.js";
import { ChatgptWebParser } from "./chatgpt-web.js";
import { ClaudeCodeV1Parser } from "./claude-code.js";
import { ClaudeWebParser } from "./claude-web.js";
import { CodexRolloutV1Parser } from "./codex.js";
import { CopilotV1Parser } from "./copilot.js";
import { CrushV1Parser } from "./crush.js";
import { CursorV3Parser } from "./cursor.js";
import { GooseV1Parser } from "./goose.js";
import { KiloParser } from "./kilo.js";
import { OpencodeV1Parser } from "./opencode.js";
import { withTokenTotals } from "./tokens.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { ZedV1Parser } from "./zed.js";

export * from "./types.js";
export { isSqliteBytes } from "./sqlite.js";
// The shape tests format detection shares with the parsers, so the two cannot
// disagree about what a Copilot Chat panel or a Roo task looks like.
export { chatEnvelopes, chatEnvelopesFromLog } from "./copilot-chat.js";
export { isCopilotEventLog } from "./copilot-events.js";
export { messageArray } from "./task-history.js";

/** Parsers fed by an upload rather than by reading a store on a machine. */
const UPLOAD_FORMATS = new Set(["canonical-bundle", "cass-export", "chatgpt-export"]);

/**
 * Conversations the desktop app reads from a person's own account on a chat
 * service (account sync). Not a store on the machine, and not a file a person
 * uploads either.
 */
const ACCOUNT_FORMATS = new Set(["chatgpt-web", "claude-web"]);

export class ParserRegistry {
  constructor(private readonly parsers: readonly VersionedParser[] = [
    new ClaudeCodeV1Parser(),
    new CodexRolloutV1Parser(),
    new AntigravityCliV1Parser(),
    new CursorV3Parser(),
    new GooseV1Parser(),
    new CrushV1Parser(),
    new ZedV1Parser(),
    new CanonicalBundleParser(),
    new CassExportParser(),
    new ChatgptExportParser(),
    new ChatgptWebParser(),
    new ClaudeWebParser(),
    new OpencodeV1Parser(),
    new CopilotV1Parser(),
    // Roo keeps the Cline task format. Kilo writes it too, and opencode's
    // database since it was rebuilt on opencode.
    new TaskHistoryParser("roo"),
    new KiloParser(),
  ]) {}

  parse(request: ParseRequest): ParseResult {
    const parser = this.parsers.find((candidate) => candidate.source === request.source && candidate.versions.includes(request.version));
    if (!parser) {
      return {
        kind: "unknown",
        diagnostic: `No parser for ${request.source}@${request.version}. Raw bytes were preserved.`,
        raw: request.raw,
      };
    }
    try {
      const result = parser.parse(request);
      // A session's total is the sum of its turns, worked out here once rather
      // than in every parser. memoar's own bundle is the exception: it carries
      // the totals it was exported with, and they are kept as written.
      if (result.kind !== "parsed" || parser.source === "canonical-bundle") return result;
      return { ...result, sessions: result.sessions.map(withTokenTotals) };
    } catch (error) {
      return {
        kind: "unknown",
        diagnostic: `Parser ${request.source}@${request.version} threw: ${error instanceof Error ? error.message : String(error)}. Raw bytes were preserved.`,
        raw: request.raw,
      };
    }
  }

  capabilities(): Record<string, readonly string[]> {
    return Object.fromEntries(this.parsers.map((parser) => [parser.source, parser.versions]));
  }

  /**
   * The coding agents whose own stores the capture agent reads off a disk.
   *
   * Not every parser is one: a ChatGPT export, a CASS export and memoar's own
   * bundle arrive by upload, and counting them would overstate what installing
   * the agent gets you. The web app used to carry this number as an English
   * literal — "Eleven agents' session stores" — kept in step with a Rust array
   * in another repository by nobody.
   */
  connectors(): string[] {
    return this.parsers
      .map((parser) => parser.source)
      .filter((source) => !UPLOAD_FORMATS.has(source) && !ACCOUNT_FORMATS.has(source))
      .sort();
  }

  /** The chat services whose conversations account sync reads. */
  accountFormats(): string[] {
    return this.parsers
      .map((parser) => parser.source)
      .filter((source) => ACCOUNT_FORMATS.has(source))
      .sort();
  }

  /** The formats a person uploads rather than the agent collecting them. */
  uploadFormats(): string[] {
    return this.parsers
      .map((parser) => parser.source)
      .filter((source) => UPLOAD_FORMATS.has(source))
      .sort();
  }
}
