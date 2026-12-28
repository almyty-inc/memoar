import type { ContentBlock, Turn } from "../../canonical/src/generated.js";
import { arrayValue, isRecord, stringValue } from "./common.js";
import { isoTime, type Mint, type WebMessage } from "./web-session.js";

/**
 * The message tree Open WebUI keeps, which chat.qwen.ai and chat.z.ai both
 * inherited: `chat.history.messages`, an object keyed by message id, each
 * message naming its `parentId` and `childrenIds`, with `role`, `content`,
 * `timestamp` in epoch seconds and the `files` the person attached.
 * open-webui/open-webui `backend/open_webui/models/chats.py` and
 * `src/lib/components/chat/Chat.svelte`.
 */

export function historyMessages(chat: Record<string, unknown>): Record<string, unknown>[] | null {
  const history = isRecord(chat.history) ? chat.history : null;
  if (!history || !isRecord(history.messages)) return null;
  const all = Object.entries(history.messages)
    .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
    .map(([key, message]) => ({ ...message, id: stringValue(message, "id") ?? key }));
  // Parents before children: by time, the order the object kept breaking ties.
  const when = (message: Record<string, unknown>) => (typeof message.timestamp === "number" ? message.timestamp : Number.MAX_SAFE_INTEGER);
  return all.map((message, index) => ({ message, index }))
    .sort((left, right) => when(left.message) - when(right.message) || left.index - right.index)
    .map(({ message }) => message);
}

export function historyRole(message: Record<string, unknown>): Turn["role"] {
  const role = stringValue(message, "role");
  return role === "assistant" || role === "system" ? role : "user";
}

/** The files a message attached, by reference. Their bytes are not here. */
export function historyFiles(message: Record<string, unknown>, mint: Mint): ContentBlock[] {
  return (arrayValue(message.files) ?? []).flatMap((file): ContentBlock[] => {
    if (!isRecord(file)) return [];
    const name = stringValue(file, "name");
    const ref = stringValue(file, "id");
    const mimeType = stringValue(file, "file_type") ?? stringValue(file, "content_type");
    return [{
      id: mint(),
      kind: "attachment",
      ...(name ? { name } : {}),
      ...(ref ? { artifactRef: ref } : {}),
      ...(mimeType ? { mimeType } : {}),
      data: file,
    }];
  });
}

/** One history message as the shared session builder takes it. */
export function historyMessage(message: Record<string, unknown>, blocks: (mint: Mint) => ContentBlock[]): WebMessage {
  return {
    id: stringValue(message, "id"),
    parent: stringValue(message, "parentId"),
    role: historyRole(message),
    createdAt: isoTime(message.timestamp),
    model: stringValue(message, "model"),
    blocks,
  };
}

/** The model a chat names first: `chat.models[0]`. */
export function chatModel(chat: Record<string, unknown>): string | null {
  const first = (arrayValue(chat.models) ?? [])[0];
  return typeof first === "string" && first.length > 0 ? first : null;
}
