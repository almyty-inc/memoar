import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { CommitArchive, CommitLink } from '../../lib/commit-links';
import type { SessionSummary } from '../../lib/types';
import { SessionCommits } from './SessionCommits';

// Synthetic ids only.
const link: CommitLink = {
  sessionId: 's1', commitSha: '0123456789abcdef0123456789abcdef01234567',
  repository: 'https://git.example.test/acme/widget', committedAt: '2026-05-01T10:05:00Z',
  turnRange: { firstOrdinal: 2, lastOrdinal: 5 },
  files: [{ path: 'src/a.ts', ranges: [{ startLine: 1, endLine: 3 }] }],
  pullRequests: ['https://git.example.test/acme/widget/pull/7'], origin: 'detected',
};
const other: SessionSummary = {
  id: 's2', title: 'Review pass', summary: '', workspace: '/w', source: 'codex', sourceLabel: 'Codex',
  createdAt: '', updatedAt: '', turnCount: 0, tokenCount: 0, redactionStatus: 'clear',
};

it('lists the commits with their turns and files, and opens another session behind the same commit', async () => {
  const forCommit = vi.fn<CommitArchive['forCommit']>()
    .mockResolvedValue([{ link, session: { ...other, id: 's1' } }, { link, session: other }]);
  const archive: CommitArchive = { forSession: vi.fn().mockResolvedValue([link]), forCommit };
  const open = vi.fn();
  render(<SessionCommits sessionId="s1" archive={archive} onOpen={open} />);
  const user = userEvent.setup();
  await user.click(await screen.findByText(/Commits \(1\)/));
  expect(screen.getByText('0123456789').closest('a')?.getAttribute('href'))
    .toBe('https://git.example.test/acme/widget/commit/0123456789abcdef0123456789abcdef01234567');
  expect(screen.getByText(/acme\/widget · .* · turns 2–5 · 1 file/)).toBeTruthy();
  expect(screen.getByText('Pull request').getAttribute('href')).toBe(link.pullRequests[0]);
  await user.click(screen.getByText('Other sessions'));
  expect(forCommit).toHaveBeenCalledWith(link.commitSha);
  await user.click(await screen.findByText('Review pass'));
  expect(open).toHaveBeenCalledWith('s2');
});

it('shows nothing when the session has no commits or the archive does not keep them', async () => {
  const archive: CommitArchive = { forSession: vi.fn().mockRejectedValue(new Error('404')), forCommit: vi.fn() };
  const { container } = render(<SessionCommits sessionId="s1" archive={archive} />);
  await Promise.resolve();
  expect(container.innerHTML).toBe('');
});
