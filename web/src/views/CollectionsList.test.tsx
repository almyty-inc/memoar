import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection } from '../lib/types';
import { CollectionsView } from './Collections';

const collections: Collection[] = [
  { id: 'c-1', name: 'Ranking', description: 'Search quality work', sessionCount: 3, updatedAt: '2026-12-01T10:00:00Z', color: '#000' },
  { id: 'c-2', name: 'Onboarding', description: '', sessionCount: 1, updatedAt: '2026-12-05T10:00:00Z', color: '#000' },
];

describe('the collections list', () => {
  beforeEach(() => { window.sessionStorage.clear(); });

  it('shows each collection with its description and count, newest first, as a link to its page', async () => {
    const onOpenCollection = vi.fn();
    render(<CollectionsView collections={collections} onOpenCollection={onOpenCollection} onCreate={vi.fn()} />);
    const rows = screen.getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/collections/c-2', '/collections/c-1']);
    expect(rows[1]).toHaveTextContent('Search quality work');
    expect(rows[1]).toHaveTextContent('3 sessions');
    await userEvent.click(rows[1]!);
    expect(onOpenCollection).toHaveBeenCalledWith('c-1');
  });

  it('opens a collection as soon as it is created', async () => {
    const user = userEvent.setup();
    const onOpenCollection = vi.fn();
    const onCreate = vi.fn().mockResolvedValue({ ...collections[0], id: 'c-9' });
    render(<CollectionsView collections={[]} onOpenCollection={onOpenCollection} onCreate={onCreate} />);
    expect(screen.getByText('No collections yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New collection' }));
    await user.type(screen.getByLabelText('Name'), 'Fresh');
    await user.click(screen.getByRole('button', { name: 'Create collection' }));
    expect(onCreate).toHaveBeenCalledWith('Fresh', '');
    expect(onOpenCollection).toHaveBeenCalledWith('c-9');
  });
});
