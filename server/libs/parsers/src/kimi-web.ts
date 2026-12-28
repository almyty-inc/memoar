import type { ContentBlock, Turn } from "../../canonical/src/generated.js";
import { arrayValue, isRecord, stringValue } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";
import { allStrings, isoTime, type Mint, textBlock, thinkingBlock, unmappedBlock, type WebMessage, webSession } from "./web-session.js";

/**
 * A www.kimi.com conversation as account sync stored it.
 *
 * The site answers `kimi.gateway.chat.v1.ChatService/ListMessages` in pages.
 * The desktop app joins every page's `messages`, each as the site sent it,
 * into one `{chatId, messages}` object. A message names its `parentId` (the
 * nil uuid at the root), its `role` as a name or an enum number, its
 * `createTime`, and holds `blocks`, each with exactly one of `text`, `think`,
 * `search`, `file`, `tool`, `artifact` and others. The shape is taken from
 * micooz/kimi-chat-exporter `lib/model.js` (`normalizeMessage`,
 * `buildThread`) and `lib/enums.js` (`ROLE`, `BLOCK_KINDS`). Not yet checked
 * against a real account.
 */

const NIL = "00000000-0000-0000-0000-000000000000";
const ROLES: Readonly<Record<string, Turn["role"]>> = { 1: "system", 2: "user", 3: "assistant", system: "system", user: "user", assistant: "assistant" };

function role(message: Record<string, unknown>): Turn["role"] {
  const raw = message.role;
  const key = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.toLowerCase().replace(/^role_/u, "") : "";
  return ROLES[key] ?? "user";
}

/** The block's one payload and its name: `{"id", "text": {...}}` is `text`. */
function payload(block: Record<string, unknown>): [string, unknown] | null {
  return Object.entries(block).find(([key]) => key !== "id") ?? null;
}

function search(value: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const pages = (arrayValue(value.webPages) ?? []).filter(isRecord);
  const text = pages
    .map((page) => ["title", "url", "snippet"].map((key) => stringValue(page, key)).filter((word): word is string => !!word).join("\n"))
    .filter((entry) => entry.length > 0)
    .join("\n\n");
  return [{ id: mint(), kind: "tool_result", name: "search", text, data: value }];
}

function file(value: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const meta = isRecord(value.meta) ? value.meta : {};
  const name = stringValue(meta, "name");
  const mimeType = stringValue(meta, "contentType");
  const ref = stringValue(value, "id");
  return [{
    id: mint(),
    kind: "attachment",
    ...(name ? { name } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(ref ? { artifactRef: ref } : {}),
    data: value,
  }];
}

function blockOf(block: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const entry = payload(block);
  if (!entry) return [];
  const [kind, raw] = entry;
  const value = isRecord(raw) ? raw : {};
  switch (kind) {
    case "text":
      return textBlock(stringValue(value, "content"), mint);
    case "think":
      return thinkingBlock([stringValue(value, "content"), stringValue(value, "summary")].filter((word) => !!word).join("\n\n"), mint);
    case "search":
      return search(value, mint);
    case "file":
      return file(value, mint);
    case "tool": {
      const text = allStrings(value.contents).join("\n");
      return [{ id: mint(), kind: "tool_result", name: "tool", text, data: value }];
    }
    case "artifact":
      return [{ id: mint(), kind: "artifact", text: allStrings(value).join("\n"), data: value }];
    default:
      return unmappedBlock(raw, kind, mint);
  }
}

export class KimiWebParser implements VersionedParser {
  readonly source = "kimi-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    const listed = arrayValue(conversation.messages);
    if (!listed) {
      return { kind: "unknown", diagnostic: "kimi-web has no `messages`: the conversation shape changed", raw: request.raw };
    }
    const messages: WebMessage[] = listed.filter(isRecord).map((message) => {
      const parent = stringValue(message, "parentId");
      return {
        id: stringValue(message, "id"),
        parent: parent && parent !== NIL ? parent : null,
        role: role(message),
        createdAt: isoTime(message.createTime),
        model: stringValue(message, "model"),
        blocks: (mint) => (arrayValue(message.blocks) ?? []).filter(isRecord).flatMap((block) => blockOf(block, mint)),
      };
    });
    const session = webSession(request.seed, {
      id: stringValue(conversation, "chatId"),
      title: stringValue(conversation, "name"),
      createdAt: null,
      updatedAt: null,
      model: null,
    }, messages);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "kimi-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }
}
