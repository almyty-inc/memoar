import type { ContentBlock, Turn } from "../../canonical/src/generated.js";
import { BUILT_IN_CALLS, CODEX_BOOKKEEPING_ITEMS, messageBlocks, outputBlock, reasoningBlock, toolData } from "./codex-items.js";
import { codexLineage } from "./codex-lineage.js";
import { codexWorkspace, CodexUsage } from "./codex-usage.js";
import { incrementUuid, isRecord, sessionModels, stringValue, withModelAndTokens } from "./common.js";
import { buildFromLines, MIN_JSON_SHARE } from "./json-lines.js";
import type { JsonLinesCounts, JsonLinesSessionBuilder, LineParser, ParseRequest, ParseResult, SessionSeed } from "./types.js";
import { parserVersion } from "./versions.js";

/** Rollout lines that are not response items: turn context, UI events, meta. */
const RESPONSE_ITEM = "response_item";

/**
 * A compaction rewrites the context, and its summary is the only account of
 * what the model kept. `replacement_history` restates items the rollout already
 * holds, so it is not read again.
 */
const COMPACTED = "compacted";

/** `{cwd, model, effort, …}`, written at the start of every turn. */
const TURN_CONTEXT = "turn_context";

/** UI events, of which only `token_count` is read here. */
const EVENT_MSG = "event_msg";

const REFUSAL = "codex rollout-v1 requires session_meta followed by response_item events";

/**
 * Codex writes a rollout as an append-only stream of response items, one per
 * step the model took: the message it produced, the reasoning behind it, and
 * every tool call and result. Only `message` items carry a role.
 *
 * Treating each item as a turn produced a transcript of hundreds of authorless
 * turns holding nothing — a real session read as 762 turns of which 740 were
 * empty. Reasoning and tool activity belong to the assistant turn they were
 * part of, so they are collected into it as blocks.
 *
 * Read one line at a time: one line broken in transit is not a broken rollout,
 * and a rollout of half a gigabyte is never held whole.
 */
class CodexSessionBuilder implements JsonLinesSessionBuilder {
  private readonly turns: Turn[] = [];
  private readonly usage = new CodexUsage();
  private meta: Record<string, unknown> | null = null;
  private records = 0;
  private events = 0;
  private onlyConversationless = true;
  private blockOrdinal = 0;
  // Each turn's model is in the `turn_context` written before it, and it
  // changes when the person switches model mid-session.
  private model: string | undefined;
  private contextCwd: string | null = null;

  constructor(private readonly seed: SessionSeed, private readonly parser: string) {}

  private readonly mintBlock = (): string => incrementUuid(this.seed.id, 0x4000000 + (this.blockOrdinal += 1));

  private newTurn(role: Turn["role"], createdAt: string, blocks: ContentBlock[]): Turn {
    const turns = this.turns;
    const turn: Turn = {
      id: incrementUuid(this.seed.id, turns.length + 1),
      ordinal: turns.length,
      parentId: turns.at(-1)?.id ?? null,
      role,
      createdAt,
      blocks,
    };
    turns.push(turn);
    return turn;
  }

  /** The assistant turn currently being assembled, opened on demand. */
  private openAssistant(createdAt: string): Turn {
    const last = this.turns.at(-1);
    if (last && last.role === "assistant") return last;
    const turn = withModelAndTokens(this.newTurn("assistant", createdAt, []), this.model ?? this.seed.models[0], this.usage.takePending());
    this.turns[this.turns.length - 1] = turn;
    return turn;
  }

  push(record: Record<string, unknown>): void {
    this.records += 1;
    if (record.type === "session_meta") this.meta ??= record;
    if (record.type === TURN_CONTEXT && isRecord(record.payload)) {
      this.model = stringValue(record.payload, "model") ?? this.model;
      this.contextCwd ??= stringValue(record.payload, "cwd");
      return;
    }
    if (record.type === EVENT_MSG && isRecord(record.payload)) {
      this.usage.read(record.payload, this.turns.at(-1));
      return;
    }
    if ((record.type !== RESPONSE_ITEM && record.type !== COMPACTED) || !isRecord(record.payload)) return;
    this.events += 1;
    if (!isConversationless(record)) this.onlyConversationless = false;
    this.item(record, record.payload);
  }

  private item(record: Record<string, unknown>, payload: Record<string, unknown>): void {
    const mintBlock = this.mintBlock;
    const createdAt = stringValue(record, "timestamp") ?? this.seed.createdAt;
    if (record.type === COMPACTED) {
      const summary = stringValue(payload, "message");
      if (summary) this.newTurn("system", createdAt, [{ id: mintBlock(), kind: "system", name: "compaction", text: summary }]);
      return;
    }
    // Older rollouts do not stamp a type on every item; one carrying a role
    // and content is a message whether or not it says so.
    const type = stringValue(payload, "type")
      ?? (stringValue(payload, "role") !== null && payload.content !== undefined ? "message" : null);

    if (type === "message") {
      const roleValue = stringValue(payload, "role");
      const blocks = messageBlocks(payload.content, mintBlock);
      if (blocks.length === 0) return;
      if (roleValue === "assistant") {
        this.openAssistant(createdAt).blocks.push(...blocks);
        return;
      }
      // Developer and system messages are the harness instructing the model.
      // They were filed as things the person typed.
      this.newTurn(roleValue === "developer" || roleValue === "system" ? "system" : "user", createdAt, blocks);
      return;
    }
    if (type === "reasoning") {
      const block = reasoningBlock(payload, mintBlock);
      if (block) this.openAssistant(createdAt).blocks.push(block);
      return;
    }
    if (type === "function_call" || type === "custom_tool_call" || (type !== null && BUILT_IN_CALLS[type])) {
      const namespace = stringValue(payload, "namespace");
      this.openAssistant(createdAt).blocks.push({
        id: mintBlock(),
        kind: "tool_call",
        name: stringValue(payload, "name") ?? BUILT_IN_CALLS[type] ?? "tool",
        callId: stringValue(payload, "call_id") ?? mintBlock(),
        data: toolData(payload),
        ...(namespace ? { ext: { namespace } } : {}),
      });
      return;
    }
    if (type === "function_call_output" || type === "custom_tool_call_output") {
      this.openAssistant(createdAt).blocks.push(outputBlock(payload, mintBlock));
      return;
    }
    if (type === "compaction") {
      const encrypted = stringValue(payload, "encrypted_content");
      if (encrypted) this.newTurn("system", createdAt, [{ id: mintBlock(), kind: "system", name: "compaction", data: { encrypted } }]);
      return;
    }
    if (type === null || CODEX_BOOKKEEPING_ITEMS.has(type)) return;
    // An item type added since this was written is kept whole rather than
    // dropped: losing what a rollout recorded is the worse answer.
    this.openAssistant(createdAt).blocks.push({ id: mintBlock(), kind: "system", name: type, data: payload, ext: { nativeKind: type } });
  }

  finish(read: JsonLinesCounts, raw: Uint8Array): ParseResult {
    const meta = this.meta;
    const mostlyJson = this.records > 0 && read.total - read.invalid >= read.total * MIN_JSON_SHARE;
    if (!mostlyJson || !meta || !isRecord(meta.payload) || this.events === 0) {
      return { kind: "unknown", diagnostic: REFUSAL, raw };
    }
    // The rollout's own id names the session in Codex, not in the archive: the
    // canonical id is the UUID the archive assigned. Putting the native id in
    // that field also meant doing arithmetic on it to derive turn ids, which
    // throws for any id that is not hexadecimal.
    const nativeSessionId = stringValue(meta.payload, "id");
    const kept = this.turns.filter((turn) => turn.blocks.length > 0);
    this.usage.flush(kept);
    const withOrdinals = kept.map((turn, ordinal) => ({ ...turn, ordinal }));

    if (!withOrdinals.some((turn) => turn.role === "user" || turn.role === "assistant")) {
      // A rollout with nothing but compactions and bookkeeping, like a guardian
      // thread, holds no conversation by Codex's own structure: read in full,
      // nothing to archive.
      if (this.onlyConversationless) {
        return { kind: "empty", parser: this.parser, diagnostic: "codex rollout-v1 holds only compactions and bookkeeping, no messages" };
      }
      // Items were there and none was a message anybody wrote, which is the
      // shape of a format this parser does not know yet.
      return { kind: "unknown", diagnostic: "codex rollout-v1 stream contained no readable messages", raw };
    }
    const models = sessionModels(this.seed.models, withOrdinals);
    // The model the turn context named last, too: a review that wrote no
    // assistant message has no turn carrying it.
    const lineage = codexLineage(meta.payload, this.model ? [...models, this.model] : models);
    return {
      kind: "parsed",
      parser: this.parser,
      sessions: [{
        ...this.seed,
        ...(nativeSessionId ? { source: { ...this.seed.source, nativeSessionId } } : {}),
        workspace: codexWorkspace(meta.payload, this.contextCwd, this.seed.workspace),
        models,
        ...(lineage ? { ext: { ...this.seed.ext, codex: lineage } } : {}),
        turns: withOrdinals,
      }],
    };
  }
}

/** A compaction, or an item Codex writes for itself, never a turn anybody took. */
function isConversationless(record: Record<string, unknown>): boolean {
  if (record.type === COMPACTED) return true;
  const type = stringValue(record.payload as Record<string, unknown>, "type");
  return type === "compaction" || (type !== null && CODEX_BOOKKEEPING_ITEMS.has(type));
}

export class CodexRolloutV1Parser implements LineParser {
  readonly source = "codex";
  readonly versions = ["rollout-v1"] as const;

  parse(request: ParseRequest): ParseResult {
    return buildFromLines(this.builder(request.seed), request.raw);
  }

  builder(seed: SessionSeed): JsonLinesSessionBuilder {
    return new CodexSessionBuilder(seed, parserVersion(this.source));
  }
}