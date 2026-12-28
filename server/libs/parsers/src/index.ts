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
import { CopilotWebParser } from "./copilot-web.js";
import { GeminiWebParser } from "./gemini-web.js";
import { M365CopilotWebParser } from "./m365copilot-web.js";
import { CrushV1Parser } from "./crush.js";
import { CursorV3Parser } from "./cursor.js";
import { DeepseekWebParser } from "./deepseek-web.js";
import { GooseV1Parser } from "./goose.js";
import { GrokWebParser } from "./grok-web.js";
import { KiloParser } from "./kilo.js";
import { KimiWebParser } from "./kimi-web.js";
import { LechatWebParser } from "./lechat-web.js";
import { OpencodeV1Parser } from "./opencode.js";
import { PerplexityWebParser } from "./perplexity-web.js";
import { QwenWebParser } from "./qwen-web.js";
import { withTokenTotals } from "./tokens.js";
import { isLineParser, type JsonLinesSessionBuilder, type ParseRequest, type ParseResult, type SessionSeed, type VersionedParser } from "./types.js";
import { ZedV1Parser } from "./zed.js";
import { ZaiWebParser } from "./zai-web.js";

export * from "./types.js";
export { isSqliteBytes } from "./sqlite.js";
export { JsonLinesTally } from "./json-lines.js";
export { LineSplitter } from "./line-splitter.js";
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
const ACCOUNT_FORMATS = new Set([
  "chatgpt-web",
  "claude-web",
  "perplexity-web",
  "grok-web",
  "lechat-web",
  "deepseek-web",
  "qwen-web",
  "kimi-web",
  "zai-web",
  "gemini-web",
  "copilot-web",
  "m365copilot-web",
]);

function noParser(source: string, version: string, raw: Uint8Array): ParseResult {
  return { kind: "unknown", diagnostic: `No parser for ${source}@${version}. Raw bytes were preserved.`, raw };
}

/** A parser's result with session totals worked out, or its failure as an unknown result. */
function settle(parser: VersionedParser, version: string, raw: Uint8Array, run: () => ParseResult): ParseResult {
  try {
    const result = run();
    // A session's total is the sum of its turns, worked out here once rather
    // than in every parser. memoar's own bundle is the exception: it carries
    // the totals it was exported with, and they are kept as written.
    if (result.kind !== "parsed" || parser.source === "canonical-bundle") return result;
    return { ...result, sessions: result.sessions.map(withTokenTotals) };
  } catch (error) {
    return {
      kind: "unknown",
      diagnostic: `Parser ${parser.source}@${version} threw: ${error instanceof Error ? error.message : String(error)}. Raw bytes were preserved.`,
      raw,
    };
  }
}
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
    new PerplexityWebParser(),
    new GrokWebParser(),
    new LechatWebParser(),
    new DeepseekWebParser(),
    new QwenWebParser(),
    new KimiWebParser(),
    new ZaiWebParser(),
    new GeminiWebParser(),
    new CopilotWebParser(),
    new M365CopilotWebParser(),
    new OpencodeV1Parser(),
    new CopilotV1Parser(),
    // Roo keeps the Cline task format. Kilo writes it too, and opencode's
    // database since it was rebuilt on opencode.
    new TaskHistoryParser("roo"),
    new KiloParser(),
  ]) {}

  parse(request: ParseRequest): ParseResult {
    const parser = this.find(request.source, request.version);
    if (!parser) return noParser(request.source, request.version, request.raw);
    return settle(parser, request.version, request.raw, () => parser.parse(request));
  }

  /**
   * A builder for a JSON lines format, fed one record at a time, so the worker
   * can parse an artifact it streams instead of holding. Null when the format
   * has no line parser. The result is settled exactly as `parse` settles it.
   */
  lines(source: string, version: string, seed: SessionSeed): JsonLinesSessionBuilder | null {
    const parser = this.find(source, version);
    if (!parser || !isLineParser(parser)) return null;
    const builder = parser.builder(seed);
    let failure: unknown = null;
    let failed = false;
    return {
      push: (record) => {
        if (failed) return;
        try {
          builder.push(record);
        } catch (error) {
          failed = true;
          failure = error;
        }
      },
      finish: (read, raw) => settle(parser, version, raw, () => {
        if (failed) throw failure;
        return builder.finish(read, raw);
      }),
    };
  }

  private find(source: string, version: string): VersionedParser | undefined {
    return this.parsers.find((candidate) => candidate.source === source && candidate.versions.includes(version));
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
