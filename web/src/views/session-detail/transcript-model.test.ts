import { describe, expect, it } from 'vitest';
import type { SessionTurn } from '../../lib/types';
import { buildTurnViews } from './transcript-model';

const at = '2026-09-01T09:00:00.000Z';

function call(id: string, callId: string): SessionTurn {
  return { id, ordinal: 0, parentId: null, role: 'assistant', createdAt: at, blocks: [{ id: `${id}-b`, kind: 'tool_call', name: 'Bash', callId, data: {} }] };
}

function result(id: string, callId: string): SessionTurn {
  return { id, ordinal: 0, parentId: null, role: 'tool', createdAt: at, blocks: [{ id: `${id}-b`, kind: 'tool_result', callId, text: 'ok', status: 'success' }] };
}

describe('the transcript model', () => {
  it('folds a result into its call and drops the turn left empty', () => {
    const views = buildTurnViews([call('t1', 'c1'), result('t2', 'c1')]);
    expect(views).toHaveLength(1);
    expect(views[0]!.results.get('c1')?.text).toBe('ok');
  });

  it('keeps a result whose call is not loaded', () => {
    expect(buildTurnViews([result('t2', 'c9')])).toHaveLength(1);
  });

  it('hands back the same view for a turn an appended page did not change', () => {
    const first = [call('t1', 'c1'), result('t2', 'c1'), call('t3', 'c2')];
    const before = buildTurnViews(first);
    const after = buildTurnViews([...first, result('t4', 'c2'), call('t5', 'c3')], before);
    expect(after[0]).toBe(before[0]);
    // The call whose result arrived in the next page is drawn again, with it.
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]!.results.get('c2')).toBeDefined();
  });
});
