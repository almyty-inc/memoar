import type { ContentBlock } from "../../canonical/src/generated.js";
import { isRecord, stringValue } from "./common.js";
import { chatModel, historyFiles, historyMessage, historyMessages } from "./open-webui-history.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";
import { isoTime, type Mint, textBlock, thinkingBlock, webSession } from "./web-session.js";

/**
 * A chat.z.ai conversation as account sync fetched it.
 *
 * Z.ai is a fork of Open WebUI. The desktop app reads `/api/v1/chats/<id>`
 * inside the person's signed-in web view and uploads the answer unchanged:
 * `{id, title, created_at, updated_at, chat: {models, history: {messages}}}`
 * as Open WebUI's `ChatResponse` has it (open-webui/open-webui
 * `backend/open_webui/models/chats.py`). Z.ai proxies post the same tree to
 * `/api/v1/chats/new` (orbitoo/zai2api `src/zai2api/zai_client.py`). Not yet
 * checked against a real account.
 */

function messageBlocks(message: Record<string, unknown>, mint: Mint): ContentBlock[] {
  return [
    ...historyFiles(message, mint),
    ...thinkingBlock(stringValue(message, "reasoning_content"), mint),
    ...textBlock(stringValue(message, "content"), mint),
  ];
}

export class ZaiWebParser implements VersionedParser {
  readonly source = "zai-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    const chat = isRecord(conversation.chat) ? conversation.chat : {};
    const listed = historyMessages(chat);
    if (!listed) {
      return { kind: "unknown", diagnostic: "zai-web has no `chat.history.messages`: the conversation shape changed", raw: request.raw };
    }
    const session = webSession(request.seed, {
      id: stringValue(conversation, "id"),
      title: stringValue(conversation, "title") ?? stringValue(chat, "title"),
      createdAt: isoTime(conversation.created_at),
      updatedAt: isoTime(conversation.updated_at),
      model: chatModel(chat),
    }, listed.map((message) => historyMessage(message, (mint) => messageBlocks(message, mint))));
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "zai-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }
}
