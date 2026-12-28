import type { ContentBlock, Turn } from "../../canonical/src/generated.js";
import { arrayValue, isRecord, stringValue } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";
import { isoTime, type Mint, textBlock, thinkingBlock, unmappedBlock, type WebMessage, webSession } from "./web-session.js";

/**
 * A chat.deepseek.com conversation as account sync fetched it.
 *
 * The desktop app reads `/api/v0/chat/history_messages?chat_session_id=<id>`
 * inside the person's signed-in web view and uploads the answer unchanged:
 * `{code, data: {biz_data: {chat_session, chat_messages}}}`. Each message
 * names its parent by number and carries `fragments` (REQUEST, RESPONSE,
 * THINK, SEARCH, FILE, TIP), or, in the older shape, flat `content` and
 * `thinking_content`. The shape is taken from nikolaylosev/ai-chat-exporter
 * `docs/platforms-deepseek.md` and its fixtures, and NIyueeE/ds-free-api
 * `ds_core/raw-api-reference.md`. Not yet checked against a real account.
 */

function idText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.length > 0 ? value : null;
}

function attachments(files: unknown, mint: Mint): ContentBlock[] {
  return (arrayValue(files) ?? []).flatMap((file): ContentBlock[] => {
    if (!isRecord(file)) return [];
    const name = stringValue(file, "file_name");
    const ref = stringValue(file, "id");
    return [{
      id: mint(),
      kind: "attachment",
      ...(name ? { name } : {}),
      ...(ref ? { artifactRef: ref } : {}),
      ...(file.is_image === true ? { mimeType: "image/*" } : {}),
      data: file,
    }];
  });
}

/** SEARCH results as one tool result: each page's title, address and snippet. */
function search(fragment: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const results = (arrayValue(fragment.results) ?? []).filter(isRecord);
  const text = results
    .map((result) => ["title", "url", "snippet"].map((key) => stringValue(result, key)).filter((word): word is string => !!word).join("\n"))
    .filter((entry) => entry.length > 0)
    .join("\n\n");
  return [{ id: mint(), kind: "tool_result", name: "web_search", text, data: fragment }];
}

function fragmentBlocks(fragment: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const type = stringValue(fragment, "type") ?? "";
  switch (type) {
    case "REQUEST":
    case "RESPONSE":
      return textBlock(stringValue(fragment, "content"), mint);
    case "TEMPLATE_RESPONSE":
    case "TIP":
      return textBlock(stringValue(fragment, "content"), mint, { nativeKind: type });
    case "THINK":
      return thinkingBlock(stringValue(fragment, "content"), mint);
    case "FILE":
      return attachments(fragment.files, mint);
    case "SEARCH":
      return search(fragment, mint);
    default:
      return unmappedBlock(fragment, type || "fragment", mint);
  }
}

function messageBlocks(message: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const fragments = (arrayValue(message.fragments) ?? []).filter(isRecord);
  if (fragments.length > 0) return fragments.flatMap((fragment) => fragmentBlocks(fragment, mint));
  // The older flat shape.
  return [
    ...attachments(message.files, mint),
    ...thinkingBlock(stringValue(message, "thinking_content"), mint),
    ...textBlock(stringValue(message, "content"), mint),
  ];
}

function role(message: Record<string, unknown>): Turn["role"] {
  return (stringValue(message, "role") ?? "").toUpperCase() === "ASSISTANT" ? "assistant" : "user";
}

export class DeepseekWebParser implements VersionedParser {
  readonly source = "deepseek-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const data = isRecord(document.value.data) ? document.value.data : {};
    const biz = isRecord(data.biz_data) ? data.biz_data : {};
    const listed = arrayValue(biz.chat_messages);
    if (!listed) {
      return { kind: "unknown", diagnostic: "deepseek-web has no `data.biz_data.chat_messages`: the conversation shape changed", raw: request.raw };
    }
    const chat = isRecord(biz.chat_session) ? biz.chat_session : {};
    const messages: WebMessage[] = listed.filter(isRecord).map((message) => ({
      id: idText(message.message_id),
      parent: idText(message.parent_id),
      role: role(message),
      createdAt: isoTime(message.inserted_at),
      // The site sends `model` empty. A named one is kept.
      model: stringValue(message, "model") || null,
      blocks: (mint) => messageBlocks(message, mint),
    }));
    const session = webSession(request.seed, {
      id: stringValue(chat, "id"),
      title: stringValue(chat, "title"),
      createdAt: isoTime(chat.inserted_at),
      updatedAt: isoTime(chat.updated_at),
      model: null,
    }, messages);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "deepseek-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }
}
