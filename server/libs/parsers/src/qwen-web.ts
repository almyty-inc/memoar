import type { ContentBlock } from "../../canonical/src/generated.js";
import { arrayValue, isRecord, stringValue } from "./common.js";
import { chatModel, historyFiles, historyMessage, historyMessages } from "./open-webui-history.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";
import { isoTime, type Mint, textBlock, thinkingBlock, unmappedBlock, webSession } from "./web-session.js";

/**
 * A chat.qwen.ai conversation as account sync fetched it.
 *
 * The desktop app reads `/api/v2/chats/<id>` inside the person's signed-in
 * web view and uploads the answer unchanged: `{success, data}`, where `data`
 * is the chat and `data.chat.history.messages` the Open WebUI message tree.
 * An assistant message keeps its answer in `content_list`, one item per
 * phase: `answer`, `thinking_summary`, `web_search`, `code_interpreter`,
 * `image_gen` and others. The shape is taken from
 * nikolaylosev/ai-chat-exporter `docs/platforms-qwen.md` and its fixtures.
 * Not yet checked against a real account.
 */

/** The strings of `extra.<key>.content`, which Qwen keeps as a list. */
function contentList(extra: Record<string, unknown>, key: string): string[] {
  const part = isRecord(extra[key]) ? extra[key] : {};
  const content = part.content;
  if (typeof content === "string") return content ? [content] : [];
  return (arrayValue(content) ?? []).filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

function phaseBlocks(item: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const phase = stringValue(item, "phase") ?? "";
  const content = stringValue(item, "content");
  const extra = isRecord(item.extra) ? item.extra : {};
  switch (phase) {
    case "answer":
      return textBlock(content, mint);
    case "think":
      return thinkingBlock(content, mint);
    case "thinking_summary": {
      const words = [...contentList(extra, "summary_title"), ...contentList(extra, "summary_thought")];
      return thinkingBlock([content, ...words].filter((word) => !!word).join("\n\n"), mint);
    }
    case "web_search": {
      const results = (arrayValue(extra.web_search_info) ?? []).filter(isRecord);
      const text = results
        .map((result) => ["title", "url", "snippet"].map((key) => stringValue(result, key)).filter((word): word is string => !!word).join("\n"))
        .filter((entry) => entry.length > 0)
        .join("\n\n");
      return [{ id: mint(), kind: "tool_result", name: "web_search", text, data: item }];
    }
    case "code_interpreter":
    case "web_extractor": {
      const call = isRecord(item.function_call) ? item.function_call : {};
      return [{ id: mint(), kind: "tool_call", name: stringValue(call, "name") ?? phase, ...(content ? { text: content } : {}), data: item }];
    }
    case "image_gen":
      return content ? [{ id: mint(), kind: "attachment", text: content, mimeType: "image/*", data: item }] : [];
    default:
      return unmappedBlock(item, phase || "content", mint);
  }
}

function messageBlocks(message: Record<string, unknown>, mint: Mint): ContentBlock[] {
  const items = (arrayValue(message.content_list) ?? []).filter(isRecord);
  const body = items.length > 0
    ? items.flatMap((item) => phaseBlocks(item, mint))
    : [...thinkingBlock(stringValue(message, "reasoning_content"), mint), ...textBlock(stringValue(message, "content"), mint)];
  // A generated image's link sits in `content` beside the phases.
  const content = items.length > 0 ? stringValue(message, "content") : null;
  return [...historyFiles(message, mint), ...body, ...textBlock(content, mint)];
}

export class QwenWebParser implements VersionedParser {
  readonly source = "qwen-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const data = isRecord(document.value.data) ? document.value.data : {};
    const chat = isRecord(data.chat) ? data.chat : {};
    const listed = historyMessages(chat);
    if (!listed) {
      return { kind: "unknown", diagnostic: "qwen-web has no `data.chat.history.messages`: the conversation shape changed", raw: request.raw };
    }
    const session = webSession(request.seed, {
      id: stringValue(data, "id"),
      title: stringValue(data, "title"),
      createdAt: isoTime(data.created_at),
      updatedAt: isoTime(data.updated_at),
      model: chatModel(chat),
    }, listed.map((message) => historyMessage(message, (mint) => messageBlocks(message, mint))));
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "qwen-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }
}
