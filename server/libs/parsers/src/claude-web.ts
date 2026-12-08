import type { Session, Turn } from "../../canonical/src/generated.js";
import { claudeMessageBlocks } from "./claude-web-content.js";
import { arrayValue, incrementUuid, isRecord, mapParent, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A claude.ai conversation as account sync fetched it.
 *
 * The desktop app reads
 * `/api/organizations/<org>/chat_conversations/<id>?tree=True&rendering_mode=messages&render_all_tools=true`
 * inside the person's own signed-in web view and uploads the body unchanged:
 * `uuid`, `name`, `model`, the timestamps and `chat_messages`, every branch
 * included, each message naming its parent.
 */

/** The parent a first message names: the tree's root, which is no message. */
const ROOT_PARENT = "00000000-0000-4000-8000-000000000000";

/** Block ids sit in a range of their own, clear of the session and turn ids. */
const BLOCK_ID_BASE = 0x2000000;

function isoOr(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? fallback : date.toISOString();
}

function role(message: Record<string, unknown>): Turn["role"] {
  return stringValue(message, "sender") === "assistant" ? "assistant" : "user";
}

/** Messages in the order the site numbered them, the creation time breaking ties. */
function ordered(messages: Record<string, unknown>[]): Record<string, unknown>[] {
  const index = (message: Record<string, unknown>) => (typeof message.index === "number" ? message.index : Number.MAX_SAFE_INTEGER);
  return [...messages].sort((left, right) => index(left) - index(right)
    || (stringValue(left, "created_at") ?? "").localeCompare(stringValue(right, "created_at") ?? ""));
}

export class ClaudeWebParser implements VersionedParser {
  readonly source = "claude-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    const listed = arrayValue(conversation.chat_messages);
    if (!listed) {
      return { kind: "unknown", diagnostic: "claude-web has no `chat_messages`: the conversation shape changed", raw: request.raw };
    }
    const session = this.toSession(conversation, listed.filter(isRecord), request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "claude-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(conversation: Record<string, unknown>, messages: Record<string, unknown>[], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    const model = stringValue(conversation, "model") ?? seed.models[0];
    const known = new Set(messages.map((message) => stringValue(message, "uuid")).filter((uuid): uuid is string => uuid !== null));
    const turns: Turn[] = [];
    for (const message of ordered(messages)) {
      const blocks = claudeMessageBlocks(message, mint);
      if (blocks.length === 0) continue;
      const nativeId = stringValue(message, "uuid") ?? `message-${turns.length}`;
      const parent = stringValue(message, "parent_message_uuid");
      const parentId = parent && parent !== ROOT_PARENT && known.has(parent) ? parent : null;
      turns.push(withModelAndTokens({
        id: turnId(nativeId, seed.id),
        ordinal: turns.length,
        parentId: mapParent(parentId, seed.id),
        role: role(message),
        createdAt: isoOr(message.created_at, seed.createdAt),
        blocks,
        // The site records no usage, so the count stays zero.
      }, model ?? undefined));
    }
    if (turns.length === 0) return null;
    const title = stringValue(conversation, "name");
    const summary = stringValue(conversation, "summary");
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(conversation, "uuid") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      ...(summary ? { summary } : {}),
      ...(model && seed.models.length === 0 ? { models: [model] } : {}),
      createdAt: isoOr(conversation.created_at, turns[0]!.createdAt),
      updatedAt: isoOr(conversation.updated_at, turns.at(-1)!.createdAt),
      turns,
    };
  }
}
