// Reads the archive for the recall replay through the memoar CLI, read-only,
// and keeps what it read in the output directory so later phases and reruns
// need no network. Nothing read here is written anywhere but that directory.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCK_CHARACTERS } from "../../../src/search/passages/build.js";

export interface ListedSession {
  id: string;
  workspace: string;
  branch?: string;
  createdAt: string;
  updatedAt: string;
  redactionStatus: string;
  turnCount: number;
  source: string;
}

export interface SlimBlock { kind: string; name?: string | null; text?: string | null }
export interface SlimTurn { ordinal: number; role: string; createdAt: string; blocks: SlimBlock[] }
export interface StoredSession extends ListedSession { title: string; turns: SlimTurn[] }

const PLACEHOLDERS = new Set(["/memoar/no-workspace", "/memoar/imports"]);

/** One read through the CLI, tried again after a pause when the archive drops the connection. */
export function callTool<T>(tool: string, args: Record<string, unknown>, attempts = 8): T {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const output = execFileSync("memoar", ["mcp", "call", tool, JSON.stringify(args)], { maxBuffer: 512 * 2 ** 20, encoding: "utf8" });
      return JSON.parse(output) as T;
    } catch (error) {
      if (attempt >= attempts) throw error;
      execFileSync("sleep", [String(15 * attempt)]);
    }
  }
}

/** Every session header, paged. */
export function listSessions(): ListedSession[] {
  const sessions: ListedSession[] = [];
  let cursor: string | undefined;
  do {
    const page = callTool<{ items: ListedSession[]; nextCursor?: string | null }>("list_sessions", { limit: 100, ...(cursor ? { cursor } : {}) });
    sessions.push(...page.items);
    cursor = page.items.length > 0 ? page.nextCursor ?? undefined : undefined;
  } while (cursor);
  return sessions;
}

/**
 * The workspaces a replay runs over: real project paths whose clear sessions
 * hold at least `minTurns` turns. Recall in v0 is scoped by workspace, so
 * sessions without one (web chats, imports) have no pool to draw from.
 */
export function replayWorkspaces(sessions: readonly ListedSession[], minTurns: number): string[] {
  const turns = new Map<string, number>();
  for (const session of sessions) {
    if (PLACEHOLDERS.has(session.workspace) || session.redactionStatus !== "clear") continue;
    turns.set(session.workspace, (turns.get(session.workspace) ?? 0) + session.turnCount);
  }
  return [...turns].filter(([, count]) => count >= minTurns).sort((a, b) => b[1] - a[1]).map(([workspace]) => workspace);
}

/** A block cut to what passages can use, so the stored corpus stays small. */
function slim(block: SlimBlock): SlimBlock {
  const cap = BLOCK_CHARACTERS[block.kind] ?? 0;
  return { kind: block.kind, name: block.name ?? null, text: (block.text ?? "").slice(0, cap) };
}

/** Fetches one session's turns, or reads them from the output directory. */
export function fetchSession(out: string, header: ListedSession): StoredSession {
  const dir = join(out, "sessions");
  const path = join(dir, `${header.id}.json`);
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as StoredSession;
  mkdirSync(dir, { recursive: true });
  const turns: SlimTurn[] = [];
  let title = "";
  let cursor: string | undefined;
  do {
    const chunk = callTool<{ session: { title: string }; turns: (SlimTurn & { blocks: SlimBlock[] })[]; nextCursor?: string | null }>(
      "get_session", { sessionId: header.id, chunkSize: 200, ...(cursor ? { cursor } : {}) });
    title = chunk.session.title;
    for (const turn of chunk.turns) {
      turns.push({ ordinal: turn.ordinal, role: turn.role, createdAt: turn.createdAt, blocks: turn.blocks.map(slim) });
    }
    cursor = chunk.turns.length > 0 ? chunk.nextCursor ?? undefined : undefined;
  } while (cursor);
  const stored: StoredSession = { ...header, title, turns };
  writeFileSync(path, JSON.stringify(stored));
  return stored;
}
