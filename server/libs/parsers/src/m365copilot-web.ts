import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { arrayValue, incrementUuid, isRecord, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A Microsoft 365 Copilot Chat conversation as account sync fetched it.
 * Unverified: built from public sources, not checked against a real account.
 *
 * The desktop app reads Substrate's `m365Copilot/GetConversation` from the
 * signed-in m365.cloud.microsoft page and uploads the answer unchanged:
 * `conversationId`, `chatName`, `createTimeUtc`, `updateTimeUtc` and
 * `messages`. A message has `messageId`, `author` (`user`, `bot`, `system`),
 * `text`, `createdAt`, `messageType`, `adaptiveCards` and
 * `sourceAttributions`. Shape from github.com/ganyuke/copilot-exporter
 * `src/api.ts` (commit a1baff6). The message types that are the service's own
 * bookkeeping, not conversation, are the ones github.com/genkidama37/
 * m365-copilot-chat-exporter skips (`SKIP_MESSAGE_TYPES`, commit 1d0f23b).
 */

const BLOCK_ID_BASE = 0x2000000;

const BOOKKEEPING = new Set([
  "CrossPluginGroundingData", "Internal", "InternalSuggestions", "InternalLoaderMessage", "InternalSearchResult",
  "InternalSearchQuery", "Suggestion", "RenderCardRequest", "GenerateContentQuery", "AdsQuery",
]);

/** A time as ISO: an ISO string, or Unix milliseconds as a number or digits. */
function isoOr(value: unknown, fallback: string): string {
  const raw = typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value;
  if (typeof raw !== "string" && typeof raw !== "number") return fallback;
  const date = new Date(raw);
  return Number.isNaN(date.valueOf()) ? fallback : date.toISOString();
}

function role(message: Record<string, unknown>): Turn["role"] {
  const author = stringValue(message, "author");
  return author === "bot" ? "assistant" : author === "system" ? "system" : "user";
}

/** An adaptive card's text, for a reply whose `text` is empty. */
function cardText(message: Record<string, unknown>): string {
  return (arrayValue(message.adaptiveCards) ?? []).filter(isRecord)
    .flatMap((card) => (arrayValue(card.body) ?? []).filter(isRecord))
    .map((item) => stringValue(item, "text") ?? "")
    .filter((words) => words.trim().length > 0)
    .join("\n\n");
}

function blocksOf(message: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const words = stringValue(message, "text")?.trim() ? stringValue(message, "text")! : cardText(message);
  const blocks: ContentBlock[] = words ? [{ id: mint(), kind: "text", text: words }] : [];
  // Sources the reply cites stay with it, as the site lists them.
  const sources = (arrayValue(message.sourceAttributions) ?? []).filter(isRecord);
  if (blocks.length > 0 && sources.length > 0) blocks[0] = { ...blocks[0]!, data: { sourceAttributions: sources } };
  return blocks;
}

export class M365CopilotWebParser implements VersionedParser {
  readonly source = "m365copilot-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    const messages = arrayValue(conversation.messages);
    if (!messages) {
      return { kind: "unknown", diagnostic: "m365copilot-web has no `messages`: the conversation shape changed", raw: request.raw };
    }
    const session = this.toSession(conversation, messages.filter(isRecord), request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "m365copilot-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(conversation: Record<string, unknown>, messages: Record<string, unknown>[], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    const turns: Turn[] = [];
    for (const [index, message] of messages.entries()) {
      const type = stringValue(message, "messageType");
      if (type && BOOKKEEPING.has(type)) continue;
      const blocks = blocksOf(message, mint);
      if (blocks.length === 0) continue;
      const previous = turns.at(-1);
      turns.push(withModelAndTokens({
        id: turnId(stringValue(message, "messageId") ?? `message-${index}`, seed.id),
        ordinal: turns.length,
        parentId: previous ? previous.id : null,
        role: role(message),
        createdAt: isoOr(message.createdAt ?? message.timestamp, seed.createdAt),
        blocks,
      }, undefined));
    }
    if (turns.length === 0) return null;
    const title = stringValue(conversation, "chatName");
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(conversation, "conversationId") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      createdAt: isoOr(conversation.createTimeUtc, turns[0]!.createdAt),
      updatedAt: isoOr(conversation.updateTimeUtc, turns.at(-1)!.createdAt),
      turns,
    };
  }
}
