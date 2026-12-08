import { describe, expect, it } from 'vitest';
import type { SessionNote } from '../../lib/notes';
import type { SessionTurn } from '../../lib/types';
import { buildTurnViews } from './transcript-model';
import { placeNotes } from './transcript-notes';

const turn = (id: string, blockIds: string[]): SessionTurn => ({
  id, ordinal: 0, parentId: null, role: 'assistant', createdAt: '2026-09-01T09:00:00.000Z',
  blocks: blockIds.map((blockId) => ({ id: blockId, kind: 'text', text: blockId })),
});
const note = (id: string, place: { turnId?: string; blockId?: string }): SessionNote => ({
  id, kind: 'note', text: id, topic: null, author: null, createdAt: '2026-09-02T00:00:00.000Z', ...place,
});

describe('where notes sit in the transcript', () => {
  const turns = [turn('t-1', ['b-1']), turn('t-2', ['b-2', 'b-3'])];
  const views = buildTurnViews(turns);

  it('puts a block note after its block and a turn note at the end of the turn', () => {
    const placed = placeNotes(views, [note('a', { blockId: 'b-3' }), note('b', { turnId: 't-1' }), note('c', {})]);
    expect(placed.get('t-2')?.byBlock.get('b-3')?.map((entry) => entry.id)).toEqual(['a']);
    expect(placed.get('t-1')?.atEnd.map((entry) => entry.id)).toEqual(['b']);
    expect(placed.size).toBe(2);
  });

  it('hands back the same entry for a turn whose notes did not change, so its row does not redraw', () => {
    const first = note('a', { turnId: 't-1' });
    const before = placeNotes(views, [first]);
    const appended = buildTurnViews([...turns, turn('t-3', ['b-4'])], views);
    const after = placeNotes(appended, [first, note('z', { turnId: 't-3' })], before);
    expect(after.get('t-1')).toBe(before.get('t-1'));
    expect(after.get('t-3')?.atEnd).toHaveLength(1);
  });
});
