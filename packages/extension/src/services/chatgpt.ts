/**
 * ChatGPT (chatgpt.com), the desktop app's `chatgpt.rs` in TypeScript.
 *
 * The site's own UI lists conversations from
 * `/backend-api/conversations?offset&limit&order=updated` and opens one from
 * `/backend-api/conversation/<id>`. Both want the session's access token as a
 * bearer header, which the page reads from `/api/auth/session`. The
 * `chatgpt-bearer` header kind does the same inside the page.
 */
import { ChatgptFiles } from "./chatgpt-files.js";
import { checked, count, encode, isRecord, send, sendJson, stamp, SyncError, textField } from "./http.js";
import type { Account, Page, Request, Service, ServiceInfo, Summary, Transport } from "./types.js";

export const CHATGPT_ORIGIN = "https://chatgpt.com";
export const CHATGPT_BASE = `${CHATGPT_ORIGIN}/backend-api`;
/** The most the list endpoint returns in one page. */
const PAGE = 100;

const INFO: ServiceInfo = {
  id: "chatgpt",
  name: "ChatGPT",
  source: "chatgpt-web",
  fileSource: "chatgpt-web-file",
  origin: CHATGPT_ORIGIN,
  signIn: `${CHATGPT_ORIGIN}/auth/login`,
  verified: true,
  conversationIn: (path) => /^\/(?:g\/[^/]+\/)?c\/([A-Za-z0-9-]{8,})/u.exec(path)?.[1] ?? null,
};

export function chatgptRequest(url: string, extra: Partial<Request> = {}): Request {
  return { url, headers: "chatgpt-bearer", ...extra };
}

function listUrl(offset: number, limit: number): string {
  return `${CHATGPT_BASE}/conversations?offset=${offset}&limit=${limit}&order=updated`;
}

/** The page after the one at `offset` that held `found` items, if any. */
export function nextOffset(body: unknown, offset: number, found: number): string | null {
  if (found === 0) return null;
  const end = offset + found;
  const total = count(body, "total");
  const more = total === undefined ? found >= PAGE : end < total;
  return more ? String(end) : null;
}

function items(body: unknown): unknown[] {
  const listed = isRecord(body) ? body.items : undefined;
  if (!Array.isArray(listed)) throw SyncError.shape("the conversation list has no `items`");
  return listed;
}

function parseOffset(cursor: string | null): number {
  const offset = cursor === null ? 0 : Number.parseInt(cursor, 10);
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
}

export const chatgpt: Service = {
  info: INFO,
  inventoryFirst: false,
  files: new ChatgptFiles(),

  async account(transport: Transport): Promise<Account> {
    items(await sendJson(transport, chatgptRequest(listUrl(0, 1))));
    return { scope: "" };
  },

  async list(transport: Transport, _account: Account, cursor: string | null): Promise<Page> {
    const offset = parseOffset(cursor);
    const body = await sendJson(transport, chatgptRequest(listUrl(offset, PAGE)));
    const listed = items(body);
    const page: Summary[] = listed.map((item) => {
      const id = textField(item, "id", "a listed conversation");
      const record = isRecord(item) ? item : {};
      const created = stamp(record.create_time);
      const updated = stamp(record.update_time) ?? created;
      if (updated === undefined) throw SyncError.shape("a listed conversation has no `update_time`");
      return created === undefined ? { id, updated } : { id, updated, created };
    });
    return { items: page, next: nextOffset(body, offset, listed.length) };
  },

  async fetch(transport: Transport, _account: Account, summary: Summary): Promise<string> {
    const url = `${CHATGPT_BASE}/conversation/${encode(summary.id)}`;
    const response = checked(await send(transport, chatgptRequest(url)));
    let body: unknown;
    try {
      body = JSON.parse(response.body) as unknown;
    } catch {
      throw SyncError.shape("a conversation was not JSON");
    }
    if (!isRecord(body) || !("mapping" in body)) throw SyncError.shape("a conversation has no `mapping`");
    return response.body;
  },
};
