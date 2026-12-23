import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionDetailView } from './SessionDetail';
import { groupFindings } from './session-detail/ShareReviewModal';
import { memoarApi } from '../lib/api';
import type { PublicSessionView } from '../lib/public-share';
import type { Annotation, SessionDetailData } from '../lib/types';

const SESSION_ID = '0191cafe-0000-7000-8000-00000000f001';

function detail(): SessionDetailData {
  return {
    session: {
      id: SESSION_ID,
      title: 'Fix the ingest pipeline',
      source: 'claude-code',
      sourceLabel: 'Claude Code',
      workspace: '/workspace/memoar',
      branch: 'main',
      createdAt: '2026-08-19T00:00:00.000Z',
      updatedAt: '2026-08-20T00:00:00.000Z',
      turnCount: 2,
      tokenCount: 0,
      redactionStatus: 'findings',
      machineName: 'workstation',
      durationMinutes: 0,
      toolCallCount: 0,
      pinned: false,
      visibility: 'private',
      tags: [],
      models: [],
    },
    turns: [],
    provenance: [],
    tokenTotals: { input: 0, output: 0, cacheRead: 0 },
  } as unknown as SessionDetailData;
}

function mask(id: string, kind: string, preview: string): Annotation {
  return {
    id,
    sessionId: SESSION_ID,
    kind: 'redaction_mask',
    value: { kind, preview, start: 10, end: 42 },
    createdAt: '2026-08-20T00:00:00.000Z',
    updatedAt: '2026-08-20T00:00:00.000Z',
  };
}

/**
 * A machine the session could have come from.
 *
 * Not an empty list: the machine lookup was written above the binding it reads,
 * and an empty list never runs the comparison, so the page rendered in tests
 * and went blank in the browser the moment an account had a machine.
 */
const MACHINES = [{
  id: '0191cafe-0000-7000-8000-00000000ma01',
  name: 'workstation',
  platform: 'darwin',
  status: 'online' as const,
  lastSeenAt: null,
  agentVersion: '0.3.0',
  sources: [],
}];

function renderDetail() {
  return render(
    <SessionDetailView
      detail={detail()}
      collections={[]}
      machines={MACHINES}
      onBack={vi.fn()}
      onBuildPack={vi.fn()}
      onConvert={vi.fn()}
      onConversionStatus={vi.fn()}
      onDeleted={vi.fn()}
      onArchiveChanged={vi.fn()}
    />,
  );
}

beforeEach(() => { vi.restoreAllMocks(); });

const PREVIEW: PublicSessionView = {
  title: 'Fix the ingest pipeline', agent: 'claude-code', project: 'memoar',
  createdAt: '2026-08-19T00:00:00.000Z', updatedAt: '2026-08-20T00:00:00.000Z', turnCount: 2,
  tokens: { input: 10, output: 20 }, models: [],
  turns: [
    { id: 't-1', role: 'user', createdAt: '2026-08-19T00:00:00.000Z', blocks: [{ id: 'b-1', kind: 'text', text: 'please fix it' }] },
    { id: 't-2', role: 'assistant', createdAt: '2026-08-19T00:01:00.000Z', blocks: [{ id: 'b-2', kind: 'text', text: 'the agent answered' }] },
  ],
};

describe('redaction review before sharing', () => {
  it('lists what the scanner actually found in this session', async () => {
    // This panel used to announce "2 findings in 1 session" and name a
    // workspace path and a commit author email — the same two every time, for
    // every session, invented. It decides whether a session may leave the
    // archive, so approving a mask over imaginary findings is worse than
    // having no review at all.
    const list = vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({
      items: [
        mask('a-1', 'aws_access_key', 'AKIA…7Q2M'),
        mask('a-2', 'private_key', '----…----'),
        { ...mask('a-3', 'note', ''), kind: 'note' },
      ],
    });

    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /Share/ }));

    expect(await screen.findByText('2 findings in this session')).toBeInTheDocument();
    expect(screen.getByText('Aws access key')).toBeInTheDocument();
    expect(screen.getByText('AKIA…7Q2M')).toBeInTheDocument();
    expect(screen.getByText('Private key')).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(SESSION_ID);
    // Notes are not findings.
    expect(screen.queryByText('Note')).not.toBeInTheDocument();
  });

  it('skips the check when the scan flagged nothing', async () => {
    // It used to say "0 findings" and ask to "Approve redactions" when there
    // was nothing to approve.
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
    const review = vi.spyOn(memoarApi, 'completeRedactionReview').mockResolvedValue({ id: 'r-1', maskCount: 0 });
    vi.spyOn(memoarApi, 'previewPublicShare').mockResolvedValue(PREVIEW);

    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /Share/ }));

    expect(await screen.findByText('No findings recorded. Check for private details before sharing.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Share this session' })).toBeInTheDocument();
    expect(screen.queryByText(/Approve/u)).not.toBeInTheDocument();
    expect(review).toHaveBeenCalledWith(SESSION_ID);
  });

  it('asks to mask what it found, then previews and publishes the public page', async () => {
    const user = userEvent.setup();
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [mask('a-1', 'credential', 'AKIA…7Q2M')] });
    vi.spyOn(memoarApi, 'completeRedactionReview').mockResolvedValue({ id: '0191cafe-0000-7000-8000-00000000r001', maskCount: 1 });
    vi.spyOn(memoarApi, 'previewPublicShare').mockResolvedValue(PREVIEW);
    const publish = vi.spyOn(memoarApi, 'publishSession').mockResolvedValue({
      id: 'p-1', sessionId: SESSION_ID, slug: 'slug-1', status: 'active', options: { hideThinking: true, hideToolOutputs: false, hiddenTurnIds: ['t-2'], hiddenBlockIds: [], allowIndexing: false },
      title: 'Fix the ingest pipeline', createdAt: '2026-08-20T00:00:00.000Z', publishedAt: '2026-08-20T00:00:00.000Z', expiresAt: null, viewCount: 0,
    });

    renderDetail();
    await user.click(screen.getByRole('button', { name: /Share/ }));
    expect(await screen.findByRole('heading', { name: 'Check before sharing' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mask these and continue' }));

    expect(await screen.findByText('This is what anyone with the link will see')).toBeInTheDocument();
    expect(await screen.findByText('the agent answered')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Hide this turn' })[1]!);
    await user.click(screen.getByRole('button', { name: 'Publish page' }));

    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION_ID, hiddenTurnIds: ['t-2'], hideThinking: true, allowIndexing: false }));
    expect(await screen.findByText(/\/s\/slug-1/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeInTheDocument();
  });

  it('states the token counts as numbers, not as bars', () => {
    // There were bars fixed at 62% and 39% whatever the session used. The
    // details list says the counts themselves.
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });

    render(
      <SessionDetailView
        detail={{ ...detail(), tokenTotals: { input: 800, output: 400, cacheRead: 200 } }}
        collections={[]}
        machines={MACHINES}
        onBack={vi.fn()}
        onBuildPack={vi.fn()}
        onConvert={vi.fn()}
        onConversionStatus={vi.fn()}
        onDeleted={vi.fn()}
        onArchiveChanged={vi.fn()}
      />,
    );

    expect(screen.getByText('800 in, 400 out, 200 cache read')).toBeInTheDocument();
  });

  it('groups many findings of one kind into one row with a count', () => {
    // 216 rows reading "Credential … Masked" ran off the screen.
    const many = Array.from({ length: 216 }, (_, index) => ({ id: `f-${index}`, kind: 'credential', preview: index < 5 ? `sk-…${index}` : '…' }));
    const groups = groupFindings([...many, { id: 'k', kind: 'private_key', preview: '' }]);
    expect(groups).toEqual([
      { kind: 'credential', count: 216, previews: ['sk-…0', 'sk-…1', 'sk-…2'] },
      { kind: 'private_key', count: 1, previews: [] },
    ]);
  });

  it('reports a failure to read the findings rather than showing none', async () => {
    // Silently showing an empty list would read as "nothing to redact" and
    // walk somebody straight into sharing an unscanned session.
    vi.spyOn(memoarApi, 'listAnnotations').mockRejectedValue(new Error('Archive unreachable'));

    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /Share/ }));

    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Archive unreachable');
    expect(dialog.queryByRole('button', { name: /continue/i })).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Notes, tags and pins could not be loaded');
  });
});
