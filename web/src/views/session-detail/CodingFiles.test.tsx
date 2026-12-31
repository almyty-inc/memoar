import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { savePolicy } from '../../lib/coding-files';
import type { SessionDetailData } from '../../lib/types';
import type { FileArchive } from '../../lib/coding-files';
import { CodingFiles } from './CodingFiles';

const detail: SessionDetailData = {
  session: {
    id: 'a', title: 'Build', summary: '', workspace: '/project', source: 'codex', sourceLabel: 'Codex',
    createdAt: '', updatedAt: '', turnCount: 0, tokenCount: 0, redactionStatus: 'clear',
  },
  turns: [], provenance: [], tokenTotals: { input: 0, output: 0, cacheRead: 0 }, nextCursor: null,
};

it('uploads only the chosen files, with no automatic transfer or duplicate retry', async () => {
  const user = userEvent.setup();
  savePolicy('test', 'codex', { attachment: false, output: true, maxMiB: 1 });
  const result = { id: '1', name: 'result.txt', kind: 'output' as const, size: 2, createdAt: '' };
  const upload = vi.fn<FileArchive['upload']>().mockResolvedValueOnce(result).mockRejectedValueOnce(new Error('Offline'));
  const archive = { list: () => Promise.resolve([]), upload, download: vi.fn(), remove: vi.fn() };
  render(<CodingFiles detail={detail} userId="test" archive={archive} />);
  await user.click(screen.getByText('Private files'));
  const input = await screen.findByLabelText('Choose session files');
  expect(screen.queryByText('Attachments')).toBeNull();
  const file = new File(['ok'], 'result.txt');
  await user.upload(input, [file, new File(['retry'], 'retry.txt')]);
  expect(upload).not.toHaveBeenCalled();
  await user.click(screen.getByText('Upload selected (2)'));
  expect(upload).toHaveBeenNthCalledWith(1, 'a', file, 'output');
  expect(await screen.findByText('Offline')).toBeTruthy();
  expect(screen.getByText('Upload selected (1)')).toBeTruthy();
  await user.click(screen.getByText('Remove…'));
  expect(archive.remove).not.toHaveBeenCalled();
  await user.click(screen.getByText('Confirm removal'));
  await waitFor(() => expect(archive.remove).toHaveBeenCalledWith('a', result));
});

it('does not expose a file input until the user opts in', async () => {
  const archive = { list: () => Promise.resolve([]), upload: vi.fn(), download: vi.fn(), remove: vi.fn() };
  render(<CodingFiles detail={detail} userId="disabled" archive={archive} />);
  await userEvent.setup().click(screen.getByText('Private files'));
  expect(await screen.findByText(/enable attachments/)).toBeTruthy();
  expect(screen.queryByLabelText('Choose session files')).toBeNull();
});
