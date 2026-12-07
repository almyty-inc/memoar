import { describe, expect, it } from 'vitest';
import { activeMinutes, activity, formatCompact, formatDuration, statsFromTurns } from './session-stats';
import type { SessionTurn } from './types';

function turn(id: string, role: SessionTurn['role'], minute: number, blocks: SessionTurn['blocks'], model?: string): SessionTurn {
  return { id, ordinal: 0, parentId: null, role, createdAt: new Date(Date.UTC(2026, 0, 1, 9, minute)).toISOString(), blocks, ...(model ? { model } : {}) };
}

describe('session figures', () => {
  it('count prompts, tool calls, changed files and compactions', () => {
    const stats = statsFromTurns([
      turn('1', 'user', 0, [{ id: 'a', kind: 'text', text: 'Fix the bug' }]),
      turn('2', 'assistant', 1, [
        { id: 'b', kind: 'tool_call', name: 'Edit', callId: 'c1', data: { file_path: 'src/a.ts' } },
        { id: 'c', kind: 'tool_call', name: 'Read', callId: 'c2', data: { file_path: 'src/b.ts' } },
        { id: 'd', kind: 'tool_call', name: 'Write', callId: 'c3', data: { file_path: 'src/a.ts' } },
      ], 'opus'),
      turn('3', 'system', 2, [{ id: 'e', kind: 'system', text: 'Conversation compacted' }]),
      turn('4', 'user', 3, [{ id: 'f', kind: 'text', text: 'This session is being continued from a previous conversation that ran out of context.' }]),
    ], true, { input: 10, output: 5, cacheRead: 100 });
    expect(stats).toMatchObject({ turns: 4, userPrompts: 1, toolCalls: 3, filesTouched: 1, compactions: 2, models: ['opus'], complete: true });
    expect(stats.tokens).toEqual({ input: 10, output: 5, cacheRead: 100 });
  });

  it('leave a long pause out of active time but keep it in the span', () => {
    // 5 + 5, then a pause of three days and one of 40 minutes, both over the 30-minute threshold.
    const stamps = [0, 5, 10, 60 * 24 * 3, 60 * 24 * 3 + 40].map((minutes) => minutes * 60_000);
    expect(activeMinutes(stamps)).toBe(10);
    const stats = statsFromTurns(stamps.map((ms, index) => ({ id: String(index), ordinal: index, parentId: null, role: 'assistant', createdAt: new Date(ms).toISOString(), blocks: [] })), true);
    expect(stats.spanMinutes).toBe(60 * 24 * 3 + 40);
    expect(stats.activeMinutes).toBe(10);
    // A 30-minute gap is still work, as the archive counts it.
    expect(activeMinutes([0, 30 * 60_000])).toBe(30);
  });

  it('spread turns over the activity buckets, first and last at the ends', () => {
    const counts = activity([0, 1, 1000], 4);
    expect(counts).toEqual([2, 0, 0, 1]);
    expect(activity([])).toHaveLength(24);
  });
});

describe('number and time formats', () => {
  it('keep token counts short', () => {
    expect(formatCompact(950)).toBe('950');
    expect(formatCompact(1234)).toBe('1.2K');
    expect(formatCompact(12_400)).toBe('12K');
    expect(formatCompact(1_234_567)).toBe('1.2M');
  });

  it('say days and hours, never thousands of minutes', () => {
    expect(formatDuration(0)).toBe('under a minute');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(380)).toBe('6 h 20 min');
    expect(formatDuration(120)).toBe('2 h');
    expect(formatDuration(209_850)).toBe('145 d 17 h');
  });
});
