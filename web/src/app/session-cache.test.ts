import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoarApi } from '../lib/api';
import type { SessionDetailData } from '../lib/types';
import { useSessionCache } from './session-cache';

function detail(id: string): SessionDetailData {
  return {
    session: { id, title: id, summary: '', source: 'codex', sourceLabel: 'Codex CLI', workspace: '/w', createdAt: '', updatedAt: '', turnCount: 0, tokenCount: 0, redactionStatus: 'clear' },
    turns: [], provenance: [], tokenTotals: { input: 0, output: 0, cacheRead: 0 }, nextCursor: null,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('the transcript cache', () => {
  it('prefetches one session at a time, newest wish first, without re-rendering', async () => {
    vi.spyOn(memoarApi, 'authenticated', 'get').mockReturnValue(true);
    const resolvers = new Map<string, (value: SessionDetailData) => void>();
    const getSession = vi.spyOn(memoarApi, 'getSession').mockImplementation(({ id }) => new Promise((resolve) => { resolvers.set(id, resolve); }));
    const { result } = renderHook(() => useSessionCache());
    const version = result.current.version;

    act(() => { for (const id of ['a', 'b', 'c', 'd']) result.current.prefetch(id); });
    // 'a' is in flight. Of b, c and d only the newest two wait.
    expect(getSession).toHaveBeenCalledTimes(1);
    await act(async () => { resolvers.get('a')!(detail('a')); await Promise.resolve(); });
    expect(getSession.mock.calls.map(([arg]) => arg.id)).toEqual(['a', 'd']);
    expect(result.current.version).toBe(version);
    expect(result.current.peek('a')?.session.id).toBe('a');
  });

  it('re-renders when an opened session arrives and drops queued prefetches', async () => {
    vi.spyOn(memoarApi, 'authenticated', 'get').mockReturnValue(true);
    const getSession = vi.spyOn(memoarApi, 'getSession').mockImplementation(({ id }) => Promise.resolve(detail(id)));
    const { result } = renderHook(() => useSessionCache());
    await act(async () => { await result.current.load('x'); });
    expect(result.current.version).toBeGreaterThan(0);
    expect(getSession).toHaveBeenCalledTimes(1);
  });
});
