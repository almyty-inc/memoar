import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { incrementUuid, mapParent, turnId, withModelAndTokens } from "./common.js";
import type { SessionSeed } from "./types.js";

/**
 * The part every account-sync parser shares once it has read a service's own
 * shape: messages in order, each naming its parent, turned into one session.
 *
 * A service's parser reads its fields into `WebMessage`s and leaves the ids,
 * ordinals, parents and timestamps to this.
 */

/** Block ids sit in a range of their own, clear of the session and turn ids. */
const BLOCK_ID_BASE = 0x2000000;

/** Mints the session's block ids, one after another. */
export type Mint = () => string;

export interface WebMessage {
  /** The service's own message id. */
  id: string | null;
  /** The message this one answers or follows, as the service names it. */
  parent: string | null;
  role: Turn["role"];
  createdAt: string | null;
  model?: string | null;
  blocks: (mint: Mint) => ContentBlock[];
}

export interface WebConversation {
  id: string | null;
  title: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  model: string | null;
}

/**
 * A stamp as an ISO time: ISO text, or epoch seconds or milliseconds as a
 * number or numeric text. Null when it is none of these.
 */
export function isoTime(value: unknown): string | null {
  let date: Date | null = null;
  const numeric = typeof value === "number" ? value : typeof value === "string" && /^\d+(\.\d+)?$/u.test(value) ? Number(value) : null;
  if (numeric !== null && Number.isFinite(numeric) && numeric > 0) {
    // Seconds until the year 33658, milliseconds after.
    date = new Date(numeric < 1e12 ? numeric * 1000 : numeric);
  } else if (typeof value === "string") {
    date = new Date(value);
  }
  return date && !Number.isNaN(date.valueOf()) ? date.toISOString() : null;
}

/** One session from a conversation's messages, or null when none says anything. */
export function webSession(seed: SessionSeed, conversation: WebConversation, messages: readonly WebMessage[]): Session | null {
  let blockOrdinal = 0;
  const mint: Mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
  const model = conversation.model ?? seed.models[0];
  // A message with nothing to show (an empty system prompt) is left out, and
  // its children link to its nearest kept ancestor instead.
  const kept = new Set<string>();
  const skipped = new Map<string, string | null>();
  const ancestor = (id: string | null): string | null => {
    const seen = new Set<string>();
    let at = id;
    while (at !== null && skipped.has(at) && !seen.has(at)) {
      seen.add(at);
      at = skipped.get(at) ?? null;
    }
    return at !== null && kept.has(at) ? at : null;
  };
  const turns: Turn[] = [];
  for (const message of messages) {
    const blocks = message.blocks(mint);
    if (blocks.length === 0) {
      if (message.id !== null) skipped.set(message.id, message.parent);
      continue;
    }
    const nativeId = message.id ?? `message-${turns.length}`;
    const parent = ancestor(message.parent);
    if (message.id !== null) kept.add(message.id);
    turns.push(withModelAndTokens({
      id: turnId(nativeId, seed.id),
      ordinal: turns.length,
      parentId: mapParent(parent, seed.id),
      role: message.role,
      createdAt: message.createdAt ?? conversation.createdAt ?? seed.createdAt,
      blocks,
      // These sites record no usage, so the count stays zero.
    }, message.model ?? model ?? undefined));
  }
  if (turns.length === 0) return null;
  const { title } = conversation;
  return {
    ...seed,
    source: { ...seed.source, nativeSessionId: conversation.id ?? seed.source.nativeSessionId ?? seed.id },
    ...(title ? { title } : {}),
    ...(model && seed.models.length === 0 ? { models: [model] } : {}),
    createdAt: conversation.createdAt ?? turns[0]!.createdAt,
    updatedAt: conversation.updatedAt ?? turns.at(-1)!.createdAt,
    turns,
  };
}

/** A text block, or none for empty text. */
export function textBlock(text: string | null | undefined, mint: Mint, ext?: Record<string, unknown>): ContentBlock[] {
  return text ? [{ id: mint(), kind: "text", text, ...(ext ? { ext } : {}) }] : [];
}

/** Every string a value holds but its type tags, for a shape nobody mapped. */
export function allStrings(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") {
    if (value.length > 0) into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value as unknown[]) allStrings(item, into);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) if (key !== "type") allStrings(item, into);
  }
  return into;
}

/** A block of a kind nobody mapped, keeping all of its words. */
export function unmappedBlock(value: unknown, nativeKind: string, mint: Mint): ContentBlock[] {
  const words = allStrings(value);
  return words.length > 0 ? [{ id: mint(), kind: "text", text: words.join("\n"), ext: { nativeKind } }] : [];
}

/** A thinking block, or none for empty text. */
export function thinkingBlock(text: string | null | undefined, mint: Mint): ContentBlock[] {
  return text ? [{ id: mint(), kind: "thinking", text }] : [];
}
