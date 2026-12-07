import type { ContentBlock } from "../../canonical/src/generated.js";
import { arrayValue, isRecord, stringValue } from "./common.js";

/**
 * The blocks of one claude.ai message.
 *
 * The site answers `chat_conversations/<id>?rendering_mode=messages` with
 * Anthropic-style content blocks: `text`, `thinking`, `tool_use` and
 * `tool_result` (web search, analysis and file tools run on the server, so
 * their results sit in the assistant's own message). An artifact is a
 * `tool_use` of the `artifacts` tool whose input holds the whole document, and
 * it is kept as an `artifact` block. Files the person attached arrive beside
 * the content, as `attachments` (text the site extracted) and `files` (images
 * and documents it stores). A block type added since this was written keeps
 * all of its strings.
 */

/** Every string a value holds, for a block type nobody mapped. */
function allStrings(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const item of value as unknown[]) allStrings(item, into);
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) if (key !== "type") allStrings(item, into);
  return into;
}

/** A tool result's text: a string, or a list of text and search-result parts. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return (arrayValue(content) ?? [])
    .map((part) => {
      if (typeof part === "string") return part;
      if (!isRecord(part)) return "";
      const words = [stringValue(part, "title"), stringValue(part, "url"), stringValue(part, "text")].filter((word): word is string => !!word);
      return words.join("\n");
    })
    .filter((text) => text.length > 0)
    .join("\n\n");
}

function artifact(block: Record<string, unknown>, mint: () => string): ContentBlock {
  const input = isRecord(block.input) ? block.input : {};
  const title = stringValue(input, "title");
  const type = stringValue(input, "type");
  const id = stringValue(input, "id");
  const language = stringValue(input, "language");
  const content = stringValue(input, "content") ?? stringValue(input, "new_str");
  return {
    id: mint(),
    kind: "artifact",
    ...(content !== null ? { text: content } : {}),
    ...(title ? { name: title } : {}),
    ...(type ? { mimeType: type } : {}),
    ...(id ? { artifactRef: id } : {}),
    ...(language ? { language } : {}),
    data: input,
  };
}

function contentBlock(block: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const type = stringValue(block, "type") ?? "text";
  switch (type) {
    case "text": {
      const text = stringValue(block, "text");
      return text ? [{ id: mint(), kind: "text", text }] : [];
    }
    case "thinking": {
      const summaries = (arrayValue(block.summaries) ?? [])
        .map((entry) => (isRecord(entry) ? stringValue(entry, "summary") : null))
        .filter((summary): summary is string => !!summary);
      const words = [stringValue(block, "thinking"), ...summaries].filter((word): word is string => !!word);
      return words.length > 0 ? [{ id: mint(), kind: "thinking", text: words.join("\n\n") }] : [];
    }
    case "tool_use": {
      const name = stringValue(block, "name") ?? "tool";
      if (name === "artifacts") return [artifact(block, mint)];
      const callId = stringValue(block, "id");
      // What the site showed while the tool ran ("Searching the web").
      const shown = stringValue(block, "message");
      return [{
        id: mint(),
        kind: "tool_call",
        name,
        ...(shown ? { text: shown } : {}),
        ...(callId ? { callId } : {}),
        data: isRecord(block.input) ? block.input : {},
      }];
    }
    case "tool_result": {
      const name = stringValue(block, "name");
      const callId = stringValue(block, "tool_use_id");
      const failed = block.is_error === true;
      return [{
        id: mint(),
        kind: failed ? "error" : "tool_result",
        text: resultText(block.content),
        ...(name ? { name } : {}),
        ...(callId ? { callId } : {}),
      }];
    }
    default: {
      const words = allStrings(block).filter((value) => value.length > 0);
      return words.length > 0 ? [{ id: mint(), kind: "text", text: words.join("\n"), ext: { nativeKind: type } }] : [];
    }
  }
}

/** `attachments`: pasted or uploaded documents whose text the site extracted. */
function attachments(message: Record<string, unknown>, mint: () => string): ContentBlock[] {
  return (arrayValue(message.attachments) ?? []).flatMap((entry): ContentBlock[] => {
    if (!isRecord(entry)) return [];
    const name = stringValue(entry, "file_name");
    const mimeType = stringValue(entry, "file_type");
    const text = stringValue(entry, "extracted_content");
    return [{
      id: mint(),
      kind: "attachment",
      ...(text ? { text } : {}),
      ...(name ? { name } : {}),
      ...(mimeType ? { mimeType } : {}),
      data: Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "extracted_content")),
    }];
  });
}

/** `files` and `files_v2`: images and documents the site stores, by reference. */
function files(message: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const seen = new Set<string>();
  return [...(arrayValue(message.files_v2) ?? []), ...(arrayValue(message.files) ?? [])].flatMap((entry): ContentBlock[] => {
    if (!isRecord(entry)) return [];
    const ref = stringValue(entry, "file_uuid") ?? stringValue(entry, "uuid");
    if (ref && seen.has(ref)) return [];
    if (ref) seen.add(ref);
    const name = stringValue(entry, "file_name");
    const kind = stringValue(entry, "file_kind");
    return [{
      id: mint(),
      kind: "attachment",
      ...(name ? { name } : {}),
      ...(ref ? { artifactRef: ref } : {}),
      ...(kind === "image" ? { mimeType: "image/*" } : {}),
      data: entry,
    }];
  });
}

export function claudeMessageBlocks(message: Record<string, unknown>, mint: () => string): ContentBlock[] {
  const content = arrayValue(message.content);
  // Messages written before content blocks carry their words in `text` only.
  const body = content && content.length > 0
    ? content.flatMap((block) => (isRecord(block) ? contentBlock(block, mint) : []))
    : contentBlock({ type: "text", text: stringValue(message, "text") ?? "" }, mint);
  return [...body, ...attachments(message, mint), ...files(message, mint)];
}
