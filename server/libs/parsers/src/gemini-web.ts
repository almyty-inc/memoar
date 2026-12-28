import type { ContentBlock, Session, Turn } from "../../canonical/src/generated.js";
import { arrayValue, incrementUuid, stringValue, turnId, withModelAndTokens } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";
import { parserVersion } from "./versions.js";
import { webDocument } from "./web-document.js";

/**
 * A Gemini conversation as account sync fetched it from gemini.google.com.
 * Unverified: built from public sources, not checked against a real account.
 *
 * The desktop app calls the web app's `hNvQHb` batchexecute RPC page by page
 * and stores every page's answer unchanged, with the list entry's id, title
 * and update time beside them, because the pages carry none of those:
 * `{format: "gemini-web", id, title, updated, pages: [answer, ...]}`.
 *
 * An answer is positional. Index 0 lists turns, newest first. In a turn,
 * index 0 is `[conversation id, response id]`, index 2 holds the prompt at
 * `[0][0]`, and index 3 holds the candidates at `[0]` and the shown one's id
 * at `[3]`. A candidate is `[id, [text], ...]` with its thinking at
 * `[37][0][0]`. The turn's `[seconds, nanos]` time sits after index 3, at a
 * position that has moved between versions. Positions from
 * github.com/kenn-io/agentsview `internal/parser/webchat/gemini_apps_web.go`
 * (commit 1282720) and github.com/HanaokaYuzu/Gemini-API
 * `src/gemini_webapi/components/chat_mixin.py` `read_chat` and `client.py`
 * `_parse_candidate` (commit f14269a).
 */

const BLOCK_ID_BASE = 0x2000000;
/** A `[seconds, nanos]` pair counts as a time only inside 2015 to 2096. */
const MIN_EPOCH = 1_420_070_400;
const MAX_EPOCH = 4_000_000_000;

function at(value: unknown, ...path: number[]): unknown {
  let current = value;
  for (const index of path) {
    const items = arrayValue(current);
    if (!items || index >= items.length) return undefined;
    current = items[index];
  }
  return current;
}

function text(value: unknown, ...path: number[]): string | null {
  const found = at(value, ...path);
  return typeof found === "string" && found.trim().length > 0 ? found : null;
}

/** An ISO time from a `[seconds, nanos]` pair, or null. */
function pairTime(value: unknown): string | null {
  const [seconds, nanos] = [at(value, 0), at(value, 1)];
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < MIN_EPOCH || seconds > MAX_EPOCH) return null;
  const extra = typeof nanos === "number" && nanos >= 0 && nanos < 1e9 ? Math.floor(nanos / 1e6) : 0;
  return new Date(seconds * 1000 + extra).toISOString();
}

/** The stored `seconds.nanos` stamp as an ISO time. */
function stampTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const [seconds, nanos] = value.split(".");
  return pairTime([Number(seconds), Number(nanos ?? 0)]);
}

/** The turn's own time: the last plausible pair after the reply. */
function turnTime(turn: unknown[]): string | null {
  for (let index = turn.length - 1; index > 3; index -= 1) {
    const time = pairTime(turn[index]);
    if (time) return time;
  }
  return null;
}

/** The candidate the web app shows: the selected one, else the first. */
function shownCandidate(turn: unknown[]): unknown {
  const candidates = arrayValue(at(turn, 3, 0)) ?? [];
  const selected = text(turn, 3, 3);
  return candidates.find((candidate) => selected !== null && text(candidate, 0) === selected) ?? candidates[0];
}

export class GeminiWebParser implements VersionedParser {
  readonly source = "gemini-web";
  readonly versions = ["2026-12"] as const;

  parse(request: ParseRequest): ParseResult {
    const document = webDocument(request.raw, this.source);
    if (document.kind === "unknown") return document;
    const conversation = document.value;
    const pages = arrayValue(conversation.pages);
    if (conversation.format !== "gemini-web" || !pages) {
      return { kind: "unknown", diagnostic: "gemini-web has no `pages`: the stored shape changed", raw: request.raw };
    }
    const turns: unknown[][] = [];
    for (const page of pages) {
      const listed = at(page, 0);
      if (listed === null || listed === undefined) continue;
      const items = arrayValue(listed);
      if (!items) return { kind: "unknown", diagnostic: "gemini-web page has no turn list at 0: the answer shape changed", raw: request.raw };
      for (const item of items) {
        const turn = arrayValue(item);
        if (!turn || turn.length <= 3) return { kind: "unknown", diagnostic: "gemini-web turn has no reply at 3: the answer shape changed", raw: request.raw };
        turns.push(turn);
      }
    }
    const session = this.toSession(conversation, turns.reverse(), request);
    if (!session) return { kind: "empty", parser: parserVersion(this.source), diagnostic: "gemini-web conversation holds no message" };
    return { kind: "parsed", parser: parserVersion(this.source), sessions: [session] };
  }

  private toSession(conversation: Record<string, unknown>, native: unknown[][], request: ParseRequest): Session | null {
    const seed = request.seed;
    let blockOrdinal = 0;
    const mint = () => incrementUuid(seed.id, BLOCK_ID_BASE + (blockOrdinal += 1));
    const turns: Turn[] = [];
    const push = (nativeId: string, role: Turn["role"], createdAt: string, blocks: ContentBlock[]) => {
      const previous = turns.at(-1);
      turns.push(withModelAndTokens({
        id: turnId(nativeId, seed.id),
        ordinal: turns.length,
        parentId: previous ? previous.id : null,
        role,
        createdAt,
        blocks,
      }, undefined));
    };
    for (const [index, turn] of native.entries()) {
      const createdAt = turnTime(turn) ?? seed.createdAt;
      const response = text(turn, 0, 1) ?? `turn-${index}`;
      const prompt = text(turn, 2, 0, 0);
      if (prompt) push(`${response}:prompt`, "user", createdAt, [{ id: mint(), kind: "text", text: prompt }]);
      const candidate = shownCandidate(turn);
      const blocks: ContentBlock[] = [];
      const thinking = text(candidate, 37, 0, 0);
      if (thinking) blocks.push({ id: mint(), kind: "thinking", text: thinking });
      const reply = text(candidate, 1, 0);
      if (reply) blocks.push({ id: mint(), kind: "text", text: reply });
      if (blocks.length > 0) push(text(candidate, 0) ?? `${response}:reply`, "assistant", createdAt, blocks);
    }
    if (turns.length === 0) return null;
    const title = stringValue(conversation, "title");
    return {
      ...seed,
      source: { ...seed.source, nativeSessionId: stringValue(conversation, "id") ?? seed.source.nativeSessionId ?? seed.id },
      ...(title ? { title } : {}),
      createdAt: turns[0]!.createdAt,
      // The list's update time also moves on a rename, so it is the end.
      updatedAt: stampTime(conversation.updated) ?? turns.at(-1)!.createdAt,
      turns,
    };
  }
}
