/**
 * Claude (claude.ai), the desktop app's `claude.rs` in TypeScript.
 *
 * The site's own UI reads the person's organizations from
 * `/api/organizations`, lists one organization's conversations from
 * `chat_conversations` and opens one with `tree=True` (every branch) and
 * `rendering_mode=messages` (content blocks). The session cookie is all it
 * sends.
 */
import { ClaudeFiles } from "./claude-files.js";
import { checked, encode, isRecord, send, sendJson, stamp, SyncError, textField } from "./http.js";
import type { Account, Page, Service, ServiceInfo, Summary, Transport } from "./types.js";

export const CLAUDE_ORIGIN = "https://claude.ai";
const BASE = `${CLAUDE_ORIGIN}/api/organizations`;
const PAGE = 50;

const INFO: ServiceInfo = {
  id: "claude",
  name: "Claude",
  source: "claude-web",
  fileSource: "claude-web-file",
  origin: CLAUDE_ORIGIN,
  signIn: `${CLAUDE_ORIGIN}/login`,
  verified: true,
  conversationIn: (path) => /^\/chat\/([0-9a-f-]{36})/iu.exec(path)?.[1] ?? null,
};

/** The organization whose chats are read: the first that can chat. */
export function organization(body: unknown): string {
  if (!Array.isArray(body)) throw SyncError.shape("the organization list is not a list");
  const canChat = (org: unknown): boolean => {
    const caps = isRecord(org) ? org.capabilities : undefined;
    return !Array.isArray(caps) || caps.some((cap) => cap === "chat");
  };
  const chosen: unknown = body.find(canChat) ?? body[0];
  // Signed in to nothing that holds chats reads as no sign-in.
  if (chosen === undefined) throw SyncError.signedOut();
  return textField(chosen, "uuid", "an organization");
}

/** The list as an array, whether bare or under `data`. */
export function listed(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray(body.data)) return body.data;
  throw SyncError.shape("the conversation list is not a list");
}

function parseOffset(cursor: string | null): number {
  const offset = cursor === null ? 0 : Number.parseInt(cursor, 10);
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
}

export const claude: Service = {
  info: INFO,
  inventoryFirst: true,
  files: new ClaudeFiles(),

  async account(transport: Transport): Promise<Account> {
    const response = await send(transport, { url: BASE });
    // claude.ai answers a missing session with 403 here, not 401.
    if (response.status === 401 || response.status === 403) throw SyncError.signedOut();
    let body: unknown;
    try {
      body = JSON.parse(checked(response).body) as unknown;
    } catch (error) {
      if (error instanceof SyncError) throw error;
      throw SyncError.shape("the organization list was not JSON");
    }
    return { scope: organization(body) };
  },

  async list(transport: Transport, account: Account, cursor: string | null): Promise<Page> {
    const offset = parseOffset(cursor);
    const url = `${BASE}/${encode(account.scope)}/chat_conversations?limit=${PAGE}&offset=${offset}`;
    const items = listed(await sendJson(transport, { url }));
    const page: Summary[] = items.map((item) => {
      const id = textField(item, "uuid", "a listed conversation");
      const record = isRecord(item) ? item : {};
      const created = stamp(record.created_at);
      const updated = stamp(record.updated_at) ?? created;
      if (updated === undefined) throw SyncError.shape("a listed conversation has no `updated_at`");
      return created === undefined ? { id, updated } : { id, updated, created };
    });
    return { items: page, next: items.length >= PAGE ? String(offset + items.length) : null };
  },

  async fetch(transport: Transport, account: Account, summary: Summary): Promise<string> {
    const url = `${BASE}/${encode(account.scope)}/chat_conversations/${encode(summary.id)}`
      + "?tree=True&rendering_mode=messages&render_all_tools=true";
    const response = checked(await send(transport, { url }));
    let body: unknown;
    try {
      body = JSON.parse(response.body) as unknown;
    } catch {
      throw SyncError.shape("a conversation was not JSON");
    }
    if (!isRecord(body) || !Array.isArray(body.chat_messages)) {
      throw SyncError.shape("a conversation has no `chat_messages`");
    }
    return response.body;
  },
};
