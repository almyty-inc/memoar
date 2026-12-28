import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { arrayValue, incrementUuid, isRecord, mapParent, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";

/**
 * A chat.mistral.ai (Le Chat) chat as account sync fetched it.
 *
 * The site speaks tRPC. The desktop app asks for `chat.byId` and
 * `message.all` in one batched GET inside the person's own signed-in web view
 * and keeps the answer: a list of `{"result":{"data":{"json": …}}}`, the chat
 * first, then its messages under `items`. A long chat's further message pages
 * follow as more entries. Field names follow open-source readers:
 * L-a-r-t/chatgpt-to-notion `src/models/mistral/types/index.ts`
 * (`MistralConversation`, `MistralMessage`), vkop007/mikacli
 * `src/platforms/llm/mistral/service.ts` and breakwater2026/TotalRecalls
 * `totalrecalls/adapters/mistral/adapter.py`. A message's text is its `text`
 * chunks, else `content`. Every version of a regenerated message is kept, each
 * linked to the version of the message it answers.
 */

/** Block ids sit in a range of their own, clear of the session and turn ids. */
const BLOCK_ID_BASE = 0x2000000;

function isoOr(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? fallback : date.toISOString();
}

/** The payloads of a tRPC batch, or null when the bytes are not one. */
function payloads(raw: Uint8Array): Record<string, unknown>[] | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw).toString("utf8")) as unknown;
  } catch {
    return null;
  }
  const entries = arrayValue(value);
  if (!entries) return null;
  return entries.flatMap((entry) => {
    const result = isRecord(entry) && isRecord(entry.result) ? entry.result : null;
    const data = result && isRecord(result.data) ? result.data : null;
    return data && isRecord(data.json) ? [data.json] : [];
  });
}

/** A message's own key: its id, and its version once regenerated. */
function nativeKey(id: string, version: unknown): string {
  return typeof version === "number" && version > 0 ? `${id}:v${version}` : id;
}

function contentBlocks(message: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const out: ContentBlock[] = [];
  const chunks = (arrayValue(message.contentChunks) ?? []).filter(isRecord);
  const text = chunks.filter((chunk) => chunk.type === "text").map((chunk) => stringValue(chunk, "text") ?? "").join("");
  for (const chunk of chunks.filter((chunk) => chunk.type === "tool_call")) {
    const name = stringValue(chunk, "name") ?? stringValue(chunk, "toolName") ?? "tool";
    out.push({ id: mint(), kind: "tool_call", name, data: chunk });
  }
  const said = text || stringValue(message, "content");
  if (said) out.push({ id: mint(), kind: "text", text: said });
  const references = (arrayValue(message.references) ?? []).filter(isRecord);
  if (references.length > 0) {
    const listed = references
      .map((reference) => [stringValue(reference, "title"), stringValue(reference, "url")].filter((word): word is string => !!word).join("\n"))
      .filter((line) => line.length > 0)
      .join("\n\n");
    out.push({ id: mint(), kind: "tool_result", name: "references", ...(listed ? { text: listed } : {}), data: { references } });
  }
  for (const file of (arrayValue(message.files) ?? []).filter(isRecord)) {
    const mime = stringValue(file, "mimeType") ?? stringValue(file, "type");
    out.push({
      id: mint(),
      kind: "attachment",
      name: stringValue(file, "name") ?? "attachment",
      ...(mime && mime.includes("/") ? { mimeType: mime } : {}),
      data: file,
    });
  }
  return out;
}

/** Turn by turn, the person before the answer, the creation time breaking ties. */
function ordered(messages: Record<string, unknown>[]): Record<string, unknown>[] {
  const turn = (message: Record<string, unknown>) => (typeof message.turn === "number" ? message.turn : Number.MAX_SAFE_INTEGER);
  const side = (message: Record<string, unknown>) => (message.role === "user" ? 0 : 1);
  return [...messages].sort((left, right) => turn(left) - turn(right)
    || side(left) - side(right)
    || (stringValue(left, "createdAt") ?? "").localeCompare(stringValue(right, "createdAt") ?? ""));
}

export class LechatWebParser implements VersionedParser {
  readonly source = "lechat-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const found = payloads(request.raw);
    if (!found) return { kind: "unknown", diagnostic: "lechat-web is not a tRPC batch: the chat shape changed", raw: request.raw };
    const pages = found.filter((payload) => Array.isArray(payload.items));
    if (pages.length === 0) {
      return { kind: "unknown", diagnostic: "lechat-web has no message `items`: the chat shape changed", raw: request.raw };
    }
    const chat = found.find((payload) => !Array.isArray(payload.items)) ?? {};
    const messages = pages.flatMap((page) => (arrayValue(page.items) ?? []).filter(isRecord));
    const session = this.toSession(chat, messages, request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "lechat-web chat holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(chat: Record<string, unknown>, messages: Record<string, unknown>[], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    const seen = new Set<string>();
    const unique = messages.filter((message) => {
      const id = stringValue(message, "id");
      const key = id ? nativeKey(id, message.version) : null;
      if (key === null) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const turns: Turn[] = [];
    for (const message of ordered(unique)) {
      const blocks = contentBlocks(message, mint);
      if (blocks.length === 0) continue;
      const id = stringValue(message, "id");
      const nativeId = id ? nativeKey(id, message.version) : `message-${turns.length}`;
      const parentId = stringValue(message, "parentId");
      const parent = parentId ? nativeKey(parentId, message.parentVersion) : null;
      turns.push(withModelAndTokens({
        id: turnId(nativeId, seed.id),
        ordinal: turns.length,
        parentId: mapParent(parent && seen.has(parent) ? parent : null, seed.id),
        role: message.role === "user" ? "user" : "assistant",
        createdAt: isoOr(message.createdAt, seed.createdAt),
        blocks,
        // The site records no usage, so the count stays zero.
      }, stringValue(message, "model") ?? undefined));
    }
    if (turns.length === 0) return null;
    const title = stringValue(chat, "userTitle") ?? stringValue(chat, "generatedTitle") ?? stringValue(chat, "title");
    const models = [...new Set(turns.map((turn) => turn.model).filter((model): model is string => !!model))];
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(chat, "id") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      ...(seed.models.length === 0 && models.length > 0 ? { models } : {}),
      createdAt: isoOr(chat.createdAt, turns[0]!.createdAt),
      updatedAt: isoOr(chat.updatedAt, turns.at(-1)!.createdAt),
      turns,
    };
  }
}
