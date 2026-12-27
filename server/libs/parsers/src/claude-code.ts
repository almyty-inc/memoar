import type { Turn } from "../../canonical/src/generated.js";
import { claudeCodeIdentity } from "./claude-code-identity.js";
import { ClaudeCodeUsage, ClaudeCodeWorkspace } from "./claude-code-usage.js";
import { parseBlock } from "./blocks.js";
import { ClaudeCodeLineageReader, subagentParentFromPath } from "./claude-code-lineage.js";
import { datedFromNeighbours, recordTurn } from "./claude-code-records.js";
import { incrementUuid, isRecord, mapParent, stringValue, turnId, withModelAndTokens } from "./common.js";
import { buildFromLines, MIN_JSON_SHARE } from "./json-lines.js";
import type { JsonLinesCounts, JsonLinesSessionBuilder, LineParser, ParseRequest, ParseResult, SessionSeed } from "./types.js";
import { parserVersion } from "./versions.js";

/** What the artifact turned out to be, in the words of what was actually read. */
function describeRefusal(read: JsonLinesCounts): string {
  if (read.total === 0) return "claude-code v1 found no lines at all: the artifact is empty";
  const howMuch = `read ${read.total - read.invalid} of ${read.total} lines as JSON`;
  const where = read.firstInvalid
    ? `; first failure at line ${read.firstInvalid.line} (${read.firstInvalid.reason}), which begins: ${read.firstInvalid.sample}`
    : "";
  if (read.binary) return `claude-code v1 expects text JSON lines but the bytes are binary (they contain NUL); ${howMuch}${where}`;
  return `claude-code v1 ${howMuch}${where}`;
}

/** The line shapes present, so "no messages" says what the file held instead. */
function describeTypes(seen: ReadonlyMap<string, number>): string {
  const ranked = [...seen].sort((left, right) => right[1] - left[1]).slice(0, 6);
  return ranked.map(([type, count]) => `${type}×${count}`).join(", ");
}

/** The fields of the first message line that identity and workspace are read from. */
function identityFields(record: Record<string, unknown>): Record<string, unknown> {
  const { sessionId, isSidechain, agentId, cwd, gitBranch } = record;
  return { sessionId, isSidechain, agentId, cwd, gitBranch };
}

const isMessage = (record: Record<string, unknown>): boolean => stringValue(record, "uuid") !== null && isRecord(record.message);

/**
 * Turns the lines of one transcript into its session, one line at a time.
 *
 * Line by line, because one corrupt line is not a corrupt transcript. A
 * redaction pass that ate the backslash off an escaped quote left 16 broken
 * lines in a 26,462-line session; reading all-or-nothing threw away the other
 * 26,445 and reported only "requires JSON lines".
 *
 * A real transcript interleaves conversation with bookkeeping Claude Code
 * keeps for itself: attachments, file-history snapshots and deltas, mode and
 * permission changes, generated titles, queued operations. Requiring uuid and
 * message on every line refused the whole file over lines that were never
 * meant to be messages.
 */
class ClaudeCodeSessionBuilder implements JsonLinesSessionBuilder {
  private readonly turns: Turn[] = [];
  private readonly undated = new Set<number>();
  private readonly usedTurnIds = new Set<string>();
  private readonly usage = new ClaudeCodeUsage();
  private readonly workspace = new ClaudeCodeWorkspace();
  private readonly lineage = new ClaudeCodeLineageReader();
  private readonly types = new Map<string, number>();
  private first: Record<string, unknown> | null = null;
  private customTitle: string | undefined;
  private anyTitle: string | undefined;
  private records = 0;
  // Blocks are numbered once for the whole session. Deriving them from
  // neighbouring record uuids produced 802 duplicate ids in a 4,369-turn
  // transcript, because adjacent uuids are close enough that the ranges met.
  private blockOrdinal = 0;
  // Blocks of the lines that are not messages are numbered in a range of their
  // own, so the ids of message blocks are the ones earlier parsers gave them,
  // and a redaction mask anchored on one still finds it after a re-parse.
  private recordOrdinal = 0;

  constructor(private readonly seed: SessionSeed, private readonly parser: string) {}

  push(record: Record<string, unknown>): void {
    const index = this.records;
    this.records += 1;
    const type = stringValue(record, "type") ?? "(no type field)";
    this.types.set(type, (this.types.get(type) ?? 0) + 1);
    this.workspace.see(record);
    this.lineage.see(record);
    // The title Claude Code shows for the conversation, a person's rename
    // winning over the generated one. The last line of each kind is current.
    const title = stringValue(record, "customTitle") ?? stringValue(record, "aiTitle");
    if (title && (record.type === "custom-title" || record.type === "ai-title")) {
      this.anyTitle = title;
      if (record.type === "custom-title") this.customTitle = title;
    }
    const turns = this.turns;
    if (stringValue(record, "timestamp") === null) this.undated.add(turns.length);
    if (isMessage(record)) {
      this.first ??= identityFields(record);
      turns.push(this.messageTurn(record, this.uniqueId(stringValue(record, "uuid")!), turns.length));
      return;
    }
    const extra = recordTurn(record, () => incrementUuid(this.seed.id, 0x9000000 + (this.recordOrdinal += 1)));
    if (!extra) {
      this.undated.delete(turns.length);
      return;
    }
    const leaf = stringValue(record, "leafUuid");
    const nativeId = stringValue(record, "uuid") ?? `summary:${leaf ?? index}`;
    turns.push({
      id: this.uniqueId(nativeId),
      ordinal: turns.length,
      parentId: mapParent(stringValue(record, "parentUuid") ?? leaf, this.seed.id),
      role: extra.role,
      createdAt: stringValue(record, "timestamp") ?? this.seed.createdAt,
      blocks: extra.blocks,
      ext: extra.ext,
    });
  }

  finish(read: JsonLinesCounts, raw: Uint8Array): ParseResult {
    if (this.records === 0 || read.total - read.invalid < read.total * MIN_JSON_SHARE) {
      return { kind: "unknown", diagnostic: describeRefusal(read), raw };
    }
    const first = this.first;
    if (!first) {
      return {
        kind: "unknown",
        raw,
        diagnostic: `claude-code v1 read ${this.records} of ${read.total} lines as JSON objects but none carried both "uuid" and "message"; saw ${describeTypes(this.types)}`,
      };
    }
    datedFromNeighbours(this.turns, this.undated);
    // A transcript names its own conversation, its working directory and its
    // branch. Without the session id the archive identified a capture by the
    // hash of the file, so the same conversation captured again after it grew
    // looked like a different session — and then failed to save, because its
    // turns already belonged to the first one. An ongoing session stopped being
    // archived after its first capture.
    //
    // A subagent transcript names its parent's session id instead of its own.
    // See `claudeCodeIdentity`. Read from the first message line, as before
    // non-message lines became turns.
    const { nativeSessionId, parent } = claudeCodeIdentity(first);
    const { cwd, branch } = this.workspace.of(first);
    const title = this.customTitle ?? this.anyTitle;
    // A sidechain without an agent id still sits in its parent's directory.
    const parentByPath = !parent && first.isSidechain === true ? subagentParentFromPath(this.seed.source.nativeSessionId) : null;
    const claudeCode = parent
      ? { parentNativeSessionId: parent.nativeSessionId, agentId: parent.agentId }
      : parentByPath ? { parentNativeSessionId: parentByPath } : this.lineage.result(nativeSessionId);
    return {
      kind: "parsed",
      parser: this.parser,
      sessions: [{
        ...this.seed,
        ...(nativeSessionId ? { source: { ...this.seed.source, nativeSessionId } } : {}),
        ...(title ? { title } : {}),
        ...(claudeCode ? { ext: { ...this.seed.ext, claudeCode } } : {}),
        ...(cwd || branch ? {
          workspace: {
            ...this.seed.workspace,
            ...(cwd ? { path: cwd } : {}),
            ...(branch ? { branch } : {}),
          },
        } : {}),
        turns: this.turns,
      }],
    };
  }

  /*
    A uuid a transcript uses twice must still become two turns.

    The turn id is derived from the record's uuid, so two records carrying one
    uuid produced two turns with one id — and their blocks then collided on
    the unique key over (tenant, turn, ordinal), failing the whole save.
    Seventeen artifacts in the dev archive, 200 MB, died exactly there:
    `duplicate key value violates unique constraint
    "content_blocks_tenantId_turnId_ordinal_key"`, losing every turn in the
    session over a repeat somewhere inside it.

    Repeats are not corruption. A record can be rewritten as a conversation
    goes on, and subagent transcripts — which are collected now, and were not
    before — reuse ids from the session that spawned them. So the later
    occurrence is given a distinct id rather than dropped: losing a turn is
    the worse answer, and the whole point of reading these files is to keep
    what is in them.

    The first occurrence keeps the derived id, so a `parentUuid` naming it
    still resolves to it, which is the right reading — a parent link means the
    original.
  */
  private uniqueId(nativeId: string): string {
    // Claude Code writes real uuids, so this normally returns exactly what
    // the transcript said. It is here for the transcript that does not.
    const derived = turnId(nativeId, this.seed.id);
    let id = derived;
    for (let attempt = 1; this.usedTurnIds.has(id); attempt += 1) id = incrementUuid(derived, attempt);
    this.usedTurnIds.add(id);
    return id;
  }

  private messageTurn(record: Record<string, unknown>, id: string, ordinal: number): Turn {
    const message = record.message as Record<string, unknown>;
    const roleValue = stringValue(message, "role") ?? stringValue(record, "type") ?? "user";
    const role = roleValue === "assistant" || roleValue === "tool" || roleValue === "system" ? roleValue : "user";
    const content = message.content;
    const rawBlocks = Array.isArray(content) ? content : [content];
    const mintBlock = () => incrementUuid(this.seed.id, 0x8000000 + (this.blockOrdinal += 1));
    const blocks = rawBlocks.map((block) => parseBlock(block, mintBlock())).filter((block) => block !== null);
    const turn = withModelAndTokens({
      id,
      ordinal,
      // Through the same derivation as the id, or a remapped turn would be
      // pointed at by a parent link that still names the original.
      parentId: mapParent(stringValue(record, "parentUuid"), this.seed.id),
      role,
      createdAt: stringValue(record, "timestamp") ?? this.seed.createdAt,
      blocks,
    }, typeof message.model === "string" ? message.model : this.seed.models[0]);
    this.usage.apply(message, turn);
    return turn;
  }
}

export class ClaudeCodeV1Parser implements LineParser {
  readonly source = "claude-code";
  readonly versions = ["v1"] as const;

  parse(request: ParseRequest): ParseResult {
    return buildFromLines(this.builder(request.seed), request.raw);
  }

  builder(seed: SessionSeed): JsonLinesSessionBuilder {
    return new ClaudeCodeSessionBuilder(seed, parserVersion(this.source));
  }
}