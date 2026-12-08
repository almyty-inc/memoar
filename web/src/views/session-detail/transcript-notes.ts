import type { SessionNote } from '../../lib/notes';
import type { TurnView } from './transcript-model';

/** The notes one turn draws: after a given block, or after the whole turn. */
export interface TurnNotes {
  byBlock: ReadonlyMap<string, readonly SessionNote[]>;
  atEnd: readonly SessionNote[];
}

/**
 * Where each note bound to a turn or block is drawn.
 *
 * A note on a block sits right after that block. A note on a turn, or on a
 * block the transcript folded into another (a tool result drawn inside its
 * call), sits at the end of the turn. A note on a turn that is not loaded yet
 * has no place until its page arrives, and the notes panel still lists it.
 *
 * `previous` is the last answer. A turn whose notes did not change gets its
 * old entry back, object for object, so its memoised row does not draw again
 * when a page is appended or another turn gains a note. Turns without notes
 * are absent, which is what they were before too.
 */
export function placeNotes(
  views: readonly TurnView[],
  notes: readonly SessionNote[],
  previous: ReadonlyMap<string, TurnNotes> = new Map(),
): Map<string, TurnNotes> {
  const placed = new Map<string, TurnNotes>();
  if (notes.length === 0) return placed;
  const turnOfBlock = new Map<string, string>();
  const turns = new Set<string>();
  for (const view of views) {
    turns.add(view.turn.id);
    for (const block of view.turn.blocks) turnOfBlock.set(block.id, view.turn.id);
  }
  const drafts = new Map<string, { byBlock: Map<string, SessionNote[]>; atEnd: SessionNote[] }>();
  const shown = new Map(views.map((view) => [view.turn.id, new Set(view.blocks.map((block) => block.id))]));
  for (const note of notes) {
    const turnId = note.blockId ? turnOfBlock.get(note.blockId) ?? note.turnId : note.turnId;
    if (!turnId || !turns.has(turnId)) continue;
    const draft = drafts.get(turnId) ?? { byBlock: new Map<string, SessionNote[]>(), atEnd: [] };
    if (note.blockId && shown.get(turnId)?.has(note.blockId)) draft.byBlock.set(note.blockId, [...(draft.byBlock.get(note.blockId) ?? []), note]);
    else draft.atEnd.push(note);
    drafts.set(turnId, draft);
  }
  for (const [turnId, draft] of drafts) {
    const old = previous.get(turnId);
    placed.set(turnId, old && sameNotes(old, draft) ? old : draft);
  }
  return placed;
}

function sameList(left: readonly SessionNote[] | undefined, right: readonly SessionNote[] | undefined): boolean {
  if (!left || !right) return left === right;
  return left.length === right.length && left.every((note, index) => note === right[index]);
}

function sameNotes(left: TurnNotes, right: TurnNotes): boolean {
  if (!sameList(left.atEnd, right.atEnd) || left.byBlock.size !== right.byBlock.size) return false;
  for (const [blockId, notes] of left.byBlock) if (!sameList(notes, right.byBlock.get(blockId))) return false;
  return true;
}
