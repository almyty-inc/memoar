// Turns stored sessions into what the replay scores: candidate spans, built
// by the same passage builder the server uses, and historical prompts.
import { createHash } from "node:crypto";
import { blockText, buildPassages } from "../../../src/search/passages/build.js";
import type { StoredSession } from "./archive.js";

export interface ReplaySpan {
  key: string;
  sessionId: string;
  workspace: string;
  branch: string | null;
  ordinal: number;
  turnStart: number;
  turnEnd: number;
  text: string;
  writtenAt: string;
}

export interface ReplayPrompt {
  id: string;
  sessionId: string;
  workspace: string;
  branch: string | null;
  turn: number;
  at: string;
  text: string;
  /** What the agent did next, for the labeller: the next turns' text, cut short. */
  after: string;
}

/**
 * A span of the same session counts as past only this many turns back: the
 * nearer ones are still in the agent's context, and recall adds nothing.
 */
export const SAME_SESSION_GAP = 300;

export function spansOf(session: StoredSession): ReplaySpan[] {
  const times = new Map(session.turns.map((turn) => [turn.ordinal, turn.createdAt]));
  const passages = buildPassages({
    title: session.title, createdAt: session.createdAt, workspace: { path: session.workspace }, source: { tool: session.source }, turns: session.turns,
  });
  return passages.filter((passage) => passage.ordinal > 0).map((passage) => ({
    key: createHash("sha1").update(`${session.id}\n${passage.ordinal}\n${passage.text}`).digest("hex"),
    sessionId: session.id,
    workspace: session.workspace,
    branch: session.branch ?? null,
    ordinal: passage.ordinal,
    turnStart: passage.turnStart,
    turnEnd: passage.turnEnd,
    text: passage.text,
    writtenAt: times.get(passage.turnEnd) ?? session.updatedAt,
  }));
}

/** Harness text that arrives as a user turn but is not somebody asking. */
const NOT_A_PROMPT = /^(?:<|\[Request interrupted|This session is being continued|Caveat:|Base directory for this skill|\[Image)/u;

/** The user's own words in a turn, or an empty string. */
export function promptText(session: StoredSession, index: number): string {
  const turn = session.turns[index]!;
  if (turn.role !== "user") return "";
  const text = turn.blocks.filter((block) => block.kind === "text").map((block) => blockText("user", block)).join("\n").trim();
  if (text.length < 40 || text.length > 4_000 || NOT_A_PROMPT.test(text)) return "";
  return text;
}

function afterText(session: StoredSession, index: number): string {
  const parts: string[] = [];
  for (const turn of session.turns.slice(index + 1, index + 40)) {
    for (const block of turn.blocks) {
      if (block.kind !== "text" && block.kind !== "error") continue;
      const text = blockText(turn.role, block);
      if (text) parts.push(`[${turn.role}] ${text.slice(0, 300)}`);
    }
    if (parts.join("\n").length > 1_200) break;
  }
  return parts.join("\n").slice(0, 1_200);
}

export function promptsOf(session: StoredSession): ReplayPrompt[] {
  const prompts: ReplayPrompt[] = [];
  session.turns.forEach((turn, index) => {
    const text = promptText(session, index);
    if (!text) return;
    prompts.push({
      id: createHash("sha1").update(`${session.id}\n${turn.ordinal}`).digest("hex").slice(0, 12),
      sessionId: session.id, workspace: session.workspace, branch: session.branch ?? null,
      turn: turn.ordinal, at: turn.createdAt, text, after: afterText(session, index),
    });
  });
  return prompts;
}

/** The spans a prompt may recall: same workspace, written before it, and out of its live context. */
export function poolFor(prompt: ReplayPrompt, spans: readonly ReplaySpan[]): ReplaySpan[] {
  return spans.filter((span) => span.workspace === prompt.workspace && span.writtenAt < prompt.at
    && (span.sessionId !== prompt.sessionId || span.turnEnd <= prompt.turn - SAME_SESSION_GAP));
}

/** A deterministic shuffle, so a rerun samples the same prompts. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  let state = seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1));
    [copy[index], copy[other]] = [copy[other]!, copy[index]!];
  }
  return copy;
}

/** Up to `count` prompts, spread evenly over workspaces, each with at least `minPool` spans to recall. */
export function samplePrompts(prompts: readonly ReplayPrompt[], spans: readonly ReplaySpan[], count: number, minPool: number, seed = 7): ReplayPrompt[] {
  const byWorkspace = new Map<string, ReplayPrompt[]>();
  for (const prompt of seededShuffle(prompts, seed)) {
    byWorkspace.set(prompt.workspace, [...byWorkspace.get(prompt.workspace) ?? [], prompt]);
  }
  const chosen: ReplayPrompt[] = [];
  const queues = [...byWorkspace.values()];
  while (chosen.length < count && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      while (queue.length > 0) {
        const prompt = queue.shift()!;
        if (poolFor(prompt, spans).length >= minPool) {
          chosen.push(prompt);
          break;
        }
      }
      if (chosen.length >= count) break;
    }
  }
  return chosen;
}
