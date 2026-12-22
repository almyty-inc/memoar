import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Machine } from '../lib/types';
import { handoffText, openCodeFile } from './session-detail/handoff';
import { ConvertModal } from './session-detail/ConvertModal';

const machines: Machine[] = [{
  id: 'm1', name: 'laptop', platform: 'darwin', status: 'online', lastSeenAt: null, agentVersion: '1',
  sources: [{ id: 'antigravity-cli', label: 'Antigravity CLI', enabled: true, sessionCount: 2, lastSyncAt: null }],
}];

describe('continuing in another agent', () => {
  it('says which agents memoar can write, the installed one first, and offers portable messages for all other agents', () => {
    const setTarget = vi.fn();
    const handoff = vi.fn().mockResolvedValue(undefined);
    render(<ConvertModal busy={false} onHandoff={handoff} convertOpen setConvertOpen={vi.fn()} target="codex" setTarget={setTarget} machines={machines} machineId="" setMachineId={vi.fn()} conversion={null} actionError={null} queueConversion={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'Continue in another agent' })).toBeInTheDocument();
    expect(screen.getByText('Resume in the agent’s native format')).toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveTextContent('Antigravity CLI');
    expect(radios[0]).toHaveTextContent('on this machine');
    const destination = screen.getByRole('combobox', { name: 'New chat in' });
    expect(screen.getByRole('link', { name: 'Open ChatGPT' })).toHaveAttribute('href', 'https://chatgpt.com/');
    for (const id of ['chatgpt-web', 'claude-web', 'grok', 'mistral', 'cursor', 'opencode', 'crush', 'goose', 'copilot', 'kilo', 'roo', 'zed']) {
      fireEvent.change(destination, { target: { value: id } });
      expect(destination).toHaveValue(id);
      if (id === 'grok') expect(screen.getByRole('link', { name: 'Open Grok' })).toHaveAttribute('href', 'https://grok.com/');
      if (id === 'mistral') expect(screen.getByRole('link', { name: 'Open Mistral' })).toHaveAttribute('href', 'https://chat.mistral.ai/');
      fireEvent.click(screen.getByRole('button', { name: 'Copy messages' }));
      expect(handoff).toHaveBeenLastCalledWith('copy');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Download Markdown' }));
    expect(handoff).toHaveBeenLastCalledWith('download');
    fireEvent.change(destination, { target: { value: 'opencode' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download OpenCode JSON' }));
    expect(handoff).toHaveBeenLastCalledWith('opencode');
    fireEvent.click(radios[1]!);
    expect(setTarget).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start native conversion' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Open on' })).toBeInTheDocument();
  });
});

it('carries visible messages across the full export and excludes internal content', () => {
  const turns = [
    { role: 'system', blocks: [{ kind: 'text', text: 'internal' }] },
    { role: 'user', blocks: [{ kind: 'text', text: 'First request' }, { kind: 'attachment', name: 'notes.txt' }] },
    { role: 'assistant', blocks: [{ kind: 'thinking', text: 'internal' }, { kind: 'text', text: 'Final answer' }] },
  ];
  const body = JSON.stringify({ sessions: [{ id: 'one', turns }] });
  const result = handoffText(body, 'one');
  expect(result).toContain('## User\n\nFirst request');
  expect(result).toContain('Final answer');
  expect(result).toContain('Attachment omitted: notes.txt');
  expect(result).not.toContain('internal');
  const native = openCodeFile(body, 'one');
  expect(native).not.toContain('internal');
  expect(native).not.toEqual(openCodeFile(body, 'one'));
  expect(JSON.parse(native)).toMatchObject({
    messages: [{ type: 'user' }, { type: 'assistant', content: [{ type: 'text', text: 'Final answer' }] }],
  });
  expect(() => handoffText(body, 'other')).toThrow();
});
