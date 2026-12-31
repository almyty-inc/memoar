import { sourceLabel } from "../../source-labels.js";

/**
 * Splits a session into passages, the unit search ranks and quotes.
 *
 * One search document per session made a long session findable only by its
 * first megabyte, which in an agent transcript is mostly system prompt and
 * tool output, and every excerpt came from there. Passages cover the whole
 * session, so a decision made in turn 3,000 is found and quoted from turn
 * 3,000.
 *
 * Raise the version when the rules below change: the backfill then rebuilds
 * every session's passages.
 */
export const PASSAGE_BUILDER_VERSION = 1;

/** The most characters one passage holds. Short enough to embed and quote whole. */
export const PASSAGE_CHARACTERS = 1_500;

/**
 * The most passages one session gets. At 1,500 characters that is nine million
 * characters of conversation, more than any real session holds once tool
 * output is cut to its head.
 */
export const MOST_PASSAGES = 6_000;

/**
 * Characters each block kind contributes. Prose is what people search for and
 * is taken whole up to a quarter of a million characters, so a line deep in a
 * pasted log is still found. Of tool output and reasoning only the head, which
 * names the command, the file or the error, so a session's tool output does
 * not crowd its conversation out of the index.
 */
export const BLOCK_CHARACTERS: Readonly<Record<string, number>> = {
  text: 250_000,
  thinking: 600,
  tool_result: 400,
  tool_call: 300,
  diff: 400,
  error: 400,
  attachment: 200,
  artifact: 200,
};

/**
 * Injected setup, not conversation: the environment and permission preambles
 * Codex sends, and AGENTS.md copied into the first message.
 */
const SETUP = /^\s*(?:<environment_context>|<permissions instructions>|# AGENTS\.md instructions|<user_instructions>)/iu;
/** Reminders a harness appends to messages, often longer than the message. */
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gu;
const PLACEHOLDER_WORKSPACES = new Set(["/memoar/no-workspace", "/memoar/imports"]);

export interface PassageSourceBlock { kind: string; text?: string | null | undefined; name?: string | null | undefined }
export interface PassageSourceTurn { ordinal: number; role: string; blocks: readonly PassageSourceBlock[] }
export interface PassageSource {
  title: string;
  summary?: string | null | undefined;
  createdAt: string;
  workspace: { path: string };
  source: { tool: string };
  turns: readonly PassageSourceTurn[];
}

export interface BuiltPassage { ordinal: number; turnStart: number; turnEnd: number; text: string }

/**
 * A line naming the session a passage comes from, indexed and embedded with
 * the passage so that "the handover in memoar" finds a passage that says only
 * "handover". It is not shown: the excerpt is the passage alone.
 */
export function contextHeader(session: Pick<PassageSource, "title" | "createdAt" | "workspace" | "source">): string {
  const path = session.workspace.path;
  const project = PLACEHOLDER_WORKSPACES.has(path) ? "" : path.split(/[\\/]/u).filter(Boolean).at(-1) ?? "";
  return [session.title.slice(0, 200), project, sourceLabel(session.source.tool), session.createdAt.slice(0, 10)]
    .filter((part) => part.length > 0).join(" | ");
}

/** The searchable text of one block, or nothing. */
export function blockText(role: string, block: PassageSourceBlock): string {
  if (role === "system" || block.kind === "system") return "";
  const cap = BLOCK_CHARACTERS[block.kind];
  if (cap === undefined) return "";
  let text = block.text ?? "";
  if (block.kind === "text") {
    if (SETUP.test(text)) return "";
    text = text.replace(REMINDER, " ");
  }
  if (block.kind === "tool_call" || block.kind === "attachment" || block.kind === "artifact") {
    text = [block.name ?? "", text].filter(Boolean).join(" ");
  }
  const cut = role === "tool" ? Math.min(cap, BLOCK_CHARACTERS.tool_result!) : cap;
  return text.slice(0, cut).trim();
}

/** Pieces no longer than a passage, cut at whitespace where there is any. */
function slices(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > PASSAGE_CHARACTERS) {
    const space = rest.lastIndexOf(" ", PASSAGE_CHARACTERS);
    const cut = space > PASSAGE_CHARACTERS / 2 ? space : PASSAGE_CHARACTERS;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) pieces.push(rest);
  return pieces;
}

/**
 * The passages of a session. The first is always the title and summary, so
 * every session has one, and the backfill can tell a session it has indexed
 * from one it has not. The rest follow the turns in order, several short turns
 * to a passage and a long message over several.
 */
export function buildPassages(session: PassageSource): BuiltPassage[] {
  const firstTurn = session.turns[0]?.ordinal ?? 0;
  const head = [session.title, session.summary ?? ""].filter((part) => part.trim().length > 0).join("\n");
  const passages: BuiltPassage[] = [{ ordinal: 0, turnStart: firstTurn, turnEnd: firstTurn, text: head.slice(0, PASSAGE_CHARACTERS) }];
  let text = "";
  let turnStart = firstTurn;
  let turnEnd = firstTurn;
  const flush = (): void => {
    if (text.length > 0 && passages.length < MOST_PASSAGES) {
      passages.push({ ordinal: passages.length, turnStart, turnEnd, text });
    }
    text = "";
  };
  for (const turn of session.turns) {
    for (const block of turn.blocks) {
      const piece = blockText(turn.role, block);
      if (!piece) continue;
      for (const part of slices(piece)) {
        if (text.length > 0 && text.length + part.length + 1 > PASSAGE_CHARACTERS) flush();
        if (text.length === 0) turnStart = turn.ordinal;
        text = text.length > 0 ? `${text}\n${part}` : part;
        turnEnd = turn.ordinal;
      }
    }
    if (passages.length >= MOST_PASSAGES) break;
  }
  flush();
  return passages;
}
