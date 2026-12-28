import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { arrayValue, incrementUuid, isRecord, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A consumer Microsoft Copilot conversation as account sync fetched it from
 * copilot.microsoft.com. Unverified: built from public sources, not checked
 * against a real account.
 *
 * The desktop app reads `/c/api/conversations/<id>/history?api-version=2`
 * and stores the answer unchanged under `history`, with the list's id, title
 * and update time beside it: `{format: "copilot-web", id, title, updated,
 * history: {results: [...]}}`. Each result has `author.type` (`human` or
 * `ai`), `createdAt` and `content` parts typed `text`, `image` (`url`,
 * `prompt`), `citation` (`url`, `title`) or `chainOfThought` (`text`,
 * `screenshotUrl`). Shape from Greasy Fork script 532612 "Copilot
 * Conversation Exporter" 2.0.0 (`partsToMarkdown`, `transformAuthor`).
 * UNVERIFIED: the field naming a message's id, read here as `id`.
 */

const BLOCK_ID_BASE = 0x2000000;

function isoOr(value: unknown, fallback: string): string {
  if (typeof value !== "string" && typeof value !== "number") return fallback;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? fallback : date.toISOString();
}

/** The blocks of one message's parts. A part type nobody mapped keeps its text. */
function partBlocks(parts: unknown[], mint: () => string): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  for (const part of parts.filter(isRecord)) {
    const type = stringValue(part, "type");
    const words = stringValue(part, "text");
    if (type === "chainOfThought") {
      const screenshot = stringValue(part, "screenshotUrl");
      if (words || screenshot) blocks.push({ id: mint(), kind: "thinking", ...(words ? { text: words } : {}), ...(screenshot ? { data: { screenshotUrl: screenshot } } : {}) });
    } else if (type === "image") {
      const prompt = stringValue(part, "prompt");
      blocks.push({ id: mint(), kind: "attachment", mimeType: "image/*", ...(prompt ? { text: prompt } : {}), data: { ...part } });
    } else if (type === "citation") {
      blocks.push({ id: mint(), kind: "text", ...(stringValue(part, "title") ? { name: stringValue(part, "title")! } : {}), text: stringValue(part, "url") ?? "", data: { ...part } });
    } else if (words) {
      blocks.push({ id: mint(), kind: "text", text: words });
    }
  }
  return blocks;
}

export class CopilotWebParser implements VersionedParser {
  readonly source = "copilot-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    const results = isRecord(conversation.history) ? arrayValue(conversation.history.results) : null;
    if (conversation.format !== "copilot-web" || !results) {
      return { kind: "unknown", diagnostic: "copilot-web has no `history.results`: the stored shape changed", raw: request.raw };
    }
    const session = this.toSession(conversation, results.filter(isRecord), request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "copilot-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(conversation: Record<string, unknown>, messages: Record<string, unknown>[], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    // Oldest first, as the exporter sorts them. Equal times keep their order.
    const ordered = messages
      .map((message, index) => ({ message, index, time: new Date(stringValue(message, "createdAt") ?? "").valueOf() || 0 }))
      .sort((left, right) => left.time - right.time || left.index - right.index);
    const turns: Turn[] = [];
    for (const { message, index } of ordered) {
      const blocks = partBlocks(arrayValue(message.content) ?? [], mint);
      if (blocks.length === 0) continue;
      const author = isRecord(message.author) ? stringValue(message.author, "type") : null;
      const previous = turns.at(-1);
      turns.push(withModelAndTokens({
        id: turnId(stringValue(message, "id") ?? `message-${index}`, seed.id),
        ordinal: turns.length,
        parentId: previous ? previous.id : null,
        role: author === "ai" ? "assistant" : "user",
        createdAt: isoOr(message.createdAt, seed.createdAt),
        blocks,
      }, undefined));
    }
    if (turns.length === 0) return null;
    const title = stringValue(conversation, "title");
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(conversation, "id") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      createdAt: turns[0]!.createdAt,
      updatedAt: isoOr(conversation.updated, turns.at(-1)!.createdAt),
      turns,
    };
  }
}
