/**
 * A run of turns in one session, inclusive at both ends. It is how a note,
 * a summary or a fact points back at the original words it came from.
 */
export interface TurnSpan {
  start: number;
  end: number;
}

/** Opens a session, at the turns given when there are some. */
export type OpenSessionAt = (sessionId: string, turns?: TurnSpan) => void;

function ordinal(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** A span from two ordinals, or undefined when the first is missing. */
export function turnSpan(start: number | null | undefined, end?: number | null): TurnSpan | undefined {
  const first = ordinal(start);
  if (first === null) return undefined;
  return { start: first, end: Math.max(first, ordinal(end) ?? first) };
}

/** `3-5` in an address, or `3` for one turn. */
export function formatTurnSpan(span: TurnSpan): string {
  return span.start === span.end ? String(span.start) : `${span.start}-${span.end}`;
}

/** The span an address carries in `?turns=`, or undefined when it carries none or nonsense. */
export function parseTurnSpan(value: string | null | undefined): TurnSpan | undefined {
  const match = /^(\d{1,7})(?:-(\d{1,7}))?$/u.exec(value?.trim() ?? '');
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = match[2] === undefined ? start : Number(match[2]);
  return end < start ? undefined : { start, end };
}

/** "turn 3" or "turns 3 to 5", for a button or a line of text. */
export function spanLabel(span: TurnSpan): string {
  return span.start === span.end ? `turn ${span.start}` : `turns ${span.start} to ${span.end}`;
}

export function inSpan(span: TurnSpan | undefined, value: number): boolean {
  return span !== undefined && value >= span.start && value <= span.end;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * The span a note's value cites. The server stamps `span`; older distilled
 * notes kept theirs under `source`.
 */
export function spanOfValue(value: Record<string, unknown>): TurnSpan | undefined {
  for (const candidate of [record(value.span), record(value.source)]) {
    const span = candidate ? turnSpan(ordinal(candidate.turnStart), ordinal(candidate.turnEnd)) : undefined;
    if (span) return span;
  }
  return undefined;
}
