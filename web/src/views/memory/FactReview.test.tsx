import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoarApi, MemoarApiError, type DistillationSettings } from '../../lib/api';
import type { MemoryFact } from '../../lib/types';
import { FactReview } from './FactReview';

function settings(overrides: Partial<DistillationSettings> = {}): DistillationSettings {
  return {
    enabled: true, provider: 'anthropic', model: null, keySet: true, keyHint: '1234', monthlyBudgetCents: 500,
    monthlySpentCents: 0, remainingCents: 500, budgetWindowStartedAt: '2026-12-01T00:00:00.000Z', ...overrides,
  };
}

function saved(markdown: string): MemoryFact {
  return {
    id: `f-${markdown.length}`, sessionId: 's-1', sessionTitle: 'A session', workspace: '/work/demo', topic: null, kind: 'fact', markdown,
    turnStart: null, turnEnd: null, origin: 'manual', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('saving facts from a session', () => {
  it('starts from a selected passage and saves it by hand when suggestions are off', async () => {
    vi.spyOn(memoarApi, 'getDistillationSettings').mockResolvedValue(settings({ enabled: false, keySet: false, provider: 'none' }));
    const create = vi.spyOn(memoarApi, 'createMemoryFact').mockImplementation((input) => Promise.resolve(saved(input.markdown)));
    const onSaved = vi.fn();
    const user = userEvent.setup();

    render(<FactReview sessionId="s-1" initialText="  Use pnpm, not npm.  " onSaved={onSaved} onCancel={vi.fn()} />);

    expect(await screen.findByText(/Suggestions are off/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suggest facts from this session' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Fact 1' })).toHaveValue('Use pnpm, not npm.');

    await user.click(screen.getByRole('button', { name: 'Save to memory' }));
    expect(create).toHaveBeenCalledWith({ sessionId: 's-1', markdown: 'Use pnpm, not npm.', kind: 'fact' });
    expect(onSaved).toHaveBeenCalledWith([saved('Use pnpm, not npm.')]);
  });

  it('shows suggested facts for review and saves only the kept ones', async () => {
    vi.spyOn(memoarApi, 'getDistillationSettings').mockResolvedValue(settings());
    vi.spyOn(memoarApi, 'proposeMemoryFacts').mockResolvedValue({
      sessionId: 's-1', costCents: 2, remainingCents: 498,
      facts: [
        { topic: 'Raw bytes', kind: 'decision', markdown: 'Keep raw bytes.', turnStart: 0, turnEnd: 1 },
        { topic: 'Noise', kind: 'solution', markdown: 'A passing observation.', turnStart: 2, turnEnd: 2 },
      ],
    });
    const create = vi.spyOn(memoarApi, 'createMemoryFact').mockImplementation((input) => Promise.resolve(saved(input.markdown)));
    const user = userEvent.setup();

    render(<FactReview sessionId="s-1" onSaved={vi.fn()} onCancel={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Suggest facts from this session' }));

    expect(await screen.findByDisplayValue('Keep raw bytes.')).toBeInTheDocument();
    const keeps = screen.getAllByRole('checkbox', { name: 'Keep' });
    await user.click(keeps[1]!);
    await user.click(screen.getByRole('button', { name: 'Save to memory' }));

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ sessionId: 's-1', markdown: 'Keep raw bytes.', kind: 'decision', topic: 'Raw bytes', turnStart: 0, turnEnd: 1 });
  });

  it('says plainly when no provider is configured, and keeps manual entry open', async () => {
    vi.spyOn(memoarApi, 'getDistillationSettings').mockResolvedValue(settings());
    vi.spyOn(memoarApi, 'proposeMemoryFacts').mockRejectedValue(new MemoarApiError(409, 'No distillation provider is configured', { code: 'distillation_provider_unconfigured' }));
    const user = userEvent.setup();

    render(<FactReview sessionId="s-1" onSaved={vi.fn()} onCancel={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Suggest facts from this session' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/No distillation provider is configured.*write the facts by hand/u);
    expect(screen.getByRole('textbox', { name: 'Fact 1' })).toBeEnabled();
  });
});
