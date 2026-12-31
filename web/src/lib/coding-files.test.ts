import { describe, it, expect } from 'vitest';
import { candidateNames, fileIssue, policyFor, savePolicy } from './coding-files';
import type { SessionTurn } from './types';

describe('manual session file selection', () => {
  it('keeps permissions separate by account, agent and type', () => {
    const off = { attachment: false, output: false, maxMiB: 5 };
    expect(policyFor('one', 'codex')).toEqual(off);
    expect(savePolicy('one', 'codex', { ...off, output: true, maxMiB: 1 })).toBe(true);
    expect(policyFor('one', 'codex')).toEqual({ ...off, output: true, maxMiB: 1 });
    expect(policyFor('two', 'codex')).toEqual(off);
    expect(policyFor('one', 'claude-code')).toEqual(off);
    expect(savePolicy('one', 'chatgpt-web', off)).toBe(false);
    savePolicy('one', 'codex', off);
  });

  it('refuses private keys, paths, hidden files, empty files and oversized files', () => {
    for (const name of ['.env', '.npmrc', 'id_rsa', 'secret.PEM', 'credentials.json', '../report.pdf']) {
      expect(fileIssue({ name, size: 12 }, 1)).toBeTruthy();
    }
    expect(fileIssue({ name: 'notes.txt', size: 0 }, 1)).toBeTruthy();
    expect(fileIssue({ name: 'notes.txt', size: 1048577 }, 1)).toBeTruthy();
    expect(fileIssue({ name: 'notes.txt', size: 1048576 }, 1)).toBeNull();
  });

  it('suggests basenames from supplied files and generated outputs, ignoring reads and failed writes', () => {
    const base = { createdAt: '', parentId: null, ordinal: 1 };
    const turns: SessionTurn[] = [
      { ...base, id: 'one', role: 'user', blocks: [
        { id: 'a', kind: 'artifact', name: 'request.pdf', mediaType: 'application/pdf' },
      ] },
      { ...base, id: 'two', role: 'assistant', blocks: [
        { id: 'b', kind: 'tool_call', name: 'Write', callId: 'w', data: { input: { file_path: '/project/result.md' } } },
        { id: 'c', kind: 'tool_call', name: 'Read', callId: 'r', data: { path: '/project/other.md' } },
        { id: 'd', kind: 'tool_call', name: 'write_file', callId: 'x', data: { path: 'failed.csv' } },
        { id: 'e', kind: 'tool_result', callId: 'x', status: 'error', text: '' },
        { id: 'f', kind: 'tool_call', name: 'apply_patch', callId: 'z', data: { input: '*** Add File: out/chart.svg' } },
      ] },
    ];
    expect(candidateNames(turns, 'attachment')).toEqual(['request.pdf']);
    expect(candidateNames(turns, 'output')).toEqual(['result.md', 'chart.svg']);
  });
});
