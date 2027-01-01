import type { ArchivedSession } from "../archive-store.js";

/** One turn of an excerpt, with its stored text as it is in the archive. */
export interface ExcerptTurn {
  ordinal: number;
  role: string;
  text: string;
  /** True when the character budget cut this turn short. */
  truncated: boolean;
}

/** The text a turn is stored with: its blocks' text, one block per line. */
export function storedTurnText(turn: ArchivedSession["turns"][number]): string {
  return turn.blocks.map((block) => block.text ?? "").join("\n");
}

/**
 * A bounded turn span of one session, quoted from the archive.
 *
 * `excerpt` is the readable form, each turn behind a `[role ordinal]` label.
 * `turns` carries the same span turn by turn with the stored text unchanged,
 * so a learning's source span reads back as the original words and not as a
 * rendering of them.
 */
export function turnExcerpt(session: ArchivedSession, request: { turnStart: number; turnEnd: number; maxChars?: number | undefined }): Record<string, unknown> {
  const maximum = request.maxChars ?? 4_000;
  const turns = session.turns.filter((turn) => turn.ordinal >= request.turnStart && turn.ordinal <= request.turnEnd);
  /*
    A span that selects no turn is a wrong question, not a blank answer.

    Nothing refused `turnStart: 40, turnEnd: 20`, and nothing refused turns
    20-40 of a twelve-turn session. Both came back as an empty excerpt, which a
    model reads as "that part of the session is empty" and quotes as an
    absence. The count of turns the session has lets the caller fix the call.
  */
  if (turns.length === 0) {
    throw new Error(
      `empty_turn_span: session ${session.id} has ${session.turns.length} turns `
      + `(ordinals ${session.turns[0]?.ordinal ?? 0}-${session.turns.at(-1)?.ordinal ?? 0}); `
      + `turnStart ${request.turnStart} to turnEnd ${request.turnEnd} selected none`,
    );
  }
  const labels = turns.map((turn) => `[${turn.role} ${turn.ordinal}] `);
  const texts = turns.map(storedTurnText);
  const pieces = texts.map((text, index) => labels[index]! + text);
  const full = pieces.join("\n");
  const excerpt = full.slice(0, maximum);
  const quoted = quotedTurns(turns, labels, texts, excerpt.length);
  return {
    sessionId: session.id,
    turnStart: turns[0]!.ordinal,
    // The last turn whose text survived the budget, not the last one asked
    // for, so `turns 0-40, truncated: true` never claims turn 40 was read.
    turnEnd: quoted.at(-1)!.ordinal,
    requestedTurnEnd: turns.at(-1)!.ordinal,
    turnCount: session.turns.length,
    excerpt,
    turns: quoted,
    truncated: full.length > maximum,
    redactionStatus: session.redactionStatus,
  };
}

/** The turns that begin inside the first `kept` characters, each cut where the budget ran out. */
function quotedTurns(turns: ArchivedSession["turns"], labels: readonly string[], texts: readonly string[], kept: number): ExcerptTurn[] {
  const quoted: ExcerptTurn[] = [];
  let offset = 0;
  for (const [index, turn] of turns.entries()) {
    if (offset >= kept && quoted.length > 0) break;
    const room = Math.max(0, kept - offset - labels[index]!.length);
    const text = texts[index]!.slice(0, room);
    quoted.push({ ordinal: turn.ordinal, role: turn.role, text, truncated: text.length < texts[index]!.length });
    offset += labels[index]!.length + texts[index]!.length + 1;
  }
  return quoted;
}
