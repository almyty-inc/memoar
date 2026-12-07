import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Machine } from '../lib/types';
import { ConvertModal } from './session-detail/ConvertModal';

const machines: Machine[] = [{
  id: 'm1', name: 'laptop', platform: 'darwin', status: 'online', lastSeenAt: null, agentVersion: '1',
  sources: [{ id: 'antigravity-cli', label: 'Antigravity CLI', enabled: true, sessionCount: 2, lastSyncAt: null }],
}];

describe('continuing in another agent', () => {
  it('says which agents memoar can write, the installed one first, and names the rest as not yet', () => {
    const setTarget = vi.fn();
    render(<ConvertModal convertOpen setConvertOpen={vi.fn()} target="codex" setTarget={setTarget} machines={machines} machineId="" setMachineId={vi.fn()} conversion={null} actionError={null} queueConversion={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'Continue in another agent' })).toBeInTheDocument();
    expect(screen.getByText('memoar can write sessions for these agents. More are coming.')).toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveTextContent('Antigravity CLI');
    expect(radios[0]).toHaveTextContent('on this machine');
    expect(screen.getByLabelText('Not yet supported')).toHaveTextContent('Cursor');
    fireEvent.click(radios[1]!);
    expect(setTarget).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Open on' })).toBeInTheDocument();
  });
});
