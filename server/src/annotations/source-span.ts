import type { Annotation } from "../../libs/canonical/src/generated.js";
import { isNoteKind } from "./note-text.js";

/**
 * The turns a note or summary was written from.
 *
 * Raw sessions are canonical and notes are derived views on top of them, so
 * every note and summary points back at the turns it came from. turnStart and
 * turnEnd are inclusive ordinals. blockId is set when the note is about one
 * block.
 */
export interface SourceSpan {
  sessionId: string;
  turnStart: number;
  turnEnd: number;
  blockId?: string;
}

/** The parts of a session a span is resolved against. */
export interface SpanSession {
  id: string;
  turns: readonly { id: string; ordinal: number; blocks: readonly { id: string }[] }[];
}

/** What a writer says about where its note came from. Every field is optional. */
export interface SpanHint {
  turnId?: string | undefined;
  blockId?: string | undefined;
  turnStart?: number | undefined;
  turnEnd?: number | undefined;
}

function ordinal(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function spanIn(candidate: Record<string, unknown> | null, sessionId: string): SourceSpan | null {
  if (!candidate) return null;
  const turnStart = ordinal(candidate.turnStart);
  const turnEnd = ordinal(candidate.turnEnd);
  if (turnStart === null || turnEnd === null || turnEnd < turnStart) return null;
  const blockId = typeof candidate.blockId === "string" && candidate.blockId ? candidate.blockId : undefined;
  return { sessionId, turnStart, turnEnd, ...(blockId ? { blockId } : {}) };
}

/**
 * The span stored on a note's value, or null when it has none.
 *
 * `value.span` is what the server stamps. `value.source` is where
 * distillation and the facts endpoint wrote a span before that, so it is read
 * when `span` is absent.
 */
export function storedSpan(annotation: Pick<Annotation, "sessionId" | "value">): SourceSpan | null {
  return spanIn(record(annotation.value.span), annotation.sessionId)
    ?? spanIn(record(annotation.value.source), annotation.sessionId);
}

/**
 * Where a note about this session points, worked out from what its writer said.
 *
 * A block or a turn resolves to the turn that holds it. A turn range is kept
 * and clamped to the turns the session has, so a model that cited turn 40 of a
 * twelve-turn session still points at turns that exist. With nothing to go on,
 * the span is the whole session: a summary is about all of it.
 * Null only for a session without turns, which has nothing to point at.
 */
export function resolveSpan(session: SpanSession, hint: SpanHint): SourceSpan | null {
  const ordinals = session.turns.map((turn) => turn.ordinal);
  if (ordinals.length === 0) return null;
  const first = Math.min(...ordinals);
  const last = Math.max(...ordinals);
  if (hint.blockId) {
    const holder = session.turns.find((turn) => turn.blocks.some((block) => block.id === hint.blockId));
    if (holder) return { sessionId: session.id, turnStart: holder.ordinal, turnEnd: holder.ordinal, blockId: hint.blockId };
  }
  if (hint.turnId) {
    const turn = session.turns.find((entry) => entry.id === hint.turnId);
    if (turn) return { sessionId: session.id, turnStart: turn.ordinal, turnEnd: turn.ordinal };
  }
  const start = ordinal(hint.turnStart);
  if (start === null) return { sessionId: session.id, turnStart: first, turnEnd: last };
  const end = Math.max(start, ordinal(hint.turnEnd) ?? start);
  const clamp = (value: number) => Math.min(last, Math.max(first, value));
  return { sessionId: session.id, turnStart: clamp(start), turnEnd: clamp(end) };
}

/** The hint a note's own fields give: its turn or block, then any range it already carries. */
export function hintOf(input: { turnId?: string | undefined; blockId?: string | undefined; value: Record<string, unknown> }): SpanHint {
  const carried = record(input.value.span) ?? record(input.value.source);
  return {
    turnId: input.turnId,
    blockId: input.blockId,
    ...(carried ? { turnStart: ordinal(carried.turnStart) ?? undefined, turnEnd: ordinal(carried.turnEnd) ?? undefined } : {}),
  };
}

/**
 * The value a note or summary is stored with: what the writer sent, with the
 * resolved span stamped on `span`. Every other kind is returned as it came.
 */
export function withSpan(
  session: SpanSession,
  input: { kind: Annotation["kind"]; turnId?: string | undefined; blockId?: string | undefined; value: Record<string, unknown> },
): Record<string, unknown> {
  if (!isNoteKind(input.kind)) return input.value;
  const span = resolveSpan(session, hintOf(input));
  return span ? { ...input.value, span } : input.value;
}

/**
 * The value an edit leaves behind. An edit that drops the span keeps the old
 * one, because the turns a note came from do not change when its words do.
 */
export function keepSpan(previous: Pick<Annotation, "kind" | "sessionId" | "value">, next: Record<string, unknown>): Record<string, unknown> {
  if (!isNoteKind(previous.kind) || spanIn(record(next.span), previous.sessionId)) return next;
  const span = storedSpan(previous);
  return span ? { ...next, span } : next;
}

/**
 * Whether a note points at turns its session has. The acceptance check for
 * "every learning is traceable": a span must exist, belong to the note's own
 * session, and start and end on ordinals the session holds.
 */
export function isResolvable(annotation: Pick<Annotation, "sessionId" | "value">, session: SpanSession | undefined): boolean {
  const span = storedSpan(annotation);
  if (!span || !session || span.sessionId !== session.id) return false;
  const ordinals = new Set(session.turns.map((turn) => turn.ordinal));
  return ordinals.has(span.turnStart) && ordinals.has(span.turnEnd);
}

/** turnStart and turnEnd of a note's stored span, to spread into a response. Empty when it has none. */
export function spanFields(annotation: Pick<Annotation, "sessionId" | "value">): { turnStart?: number; turnEnd?: number } {
  const span = storedSpan(annotation);
  return span ? { turnStart: span.turnStart, turnEnd: span.turnEnd } : {};
}
