import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoarApi, MemoarApiError } from '../lib/api';
import type { SessionDetailData } from '../lib/types';
import { mapSessionDetail } from '../lib/api/mappers';
import { SessionFiles } from './session-detail/SessionFiles';
import { SessionDetailView } from './SessionDetail';
import { SessionPane } from './SessionPane';

function detail(): SessionDetailData {
  return {
    session: {
      id: 's-1', title: 'Fix the ingest pipeline', summary: 'Archived coding session',
      source: 'claude-code', sourceLabel: 'Claude Code', workspace: '/workspace/memoar',
      createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:30:00.000Z',
      turnCount: 1, tokenCount: 40, durationMinutes: 30, redactionStatus: 'clear',
    },
    turns: [{
      id: 't-1', ordinal: 1, parentId: null, role: 'assistant', createdAt: '2026-09-01T09:00:00.000Z',
      blocks: [{ id: 'b-1', kind: 'thinking', text: 'Weighing two parsers' }],
    }],
    provenance: [],
    tokenTotals: { input: 20, output: 20, cacheRead: 0 },
    nextCursor: null,
  };
}

function view(data = detail()) {
  return (
    <SessionDetailView
      detail={data}
      collections={[]}
      machines={[]}
      onBack={vi.fn()}
      onBuildPack={vi.fn()}
      onConvert={vi.fn()}
      onConversionStatus={vi.fn()}
      onDeleted={vi.fn()}
      onArchiveChanged={vi.fn()}
    />
  );
}

afterEach(() => { vi.restoreAllMocks(); });

describe('a session action that fails', () => {
  it('says so on the page, rather than into a dialog nobody has open', async () => {
    /*
      Pinning, unpinning and exporting all happen with every modal closed, and
      every one of them wrote its failure to a state rendered only inside the
      convert, pack and collection dialogs. The button stopped being busy, the
      label did not change, and the reader was told nothing at all.
    */
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
    vi.spyOn(memoarApi, 'createAnnotation').mockRejectedValue(new Error('Annotation store is read-only'));
    const user = userEvent.setup();
    render(view());

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: /Pin session/u }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Annotation store is read-only');
  });

  it('says so inside the share dialog, which covers the page', async () => {
    // Approving a redaction review wrote to the same page-level state, and this
    // dialog is drawn on top of it, so a refused review left the reader looking
    // at an unchanged dialog with nothing to read and nothing to do.
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
    vi.spyOn(memoarApi, 'completeRedactionReview').mockRejectedValue(new Error('This session has changed since the scan'));
    const user = userEvent.setup();
    render(view());

    await user.click(screen.getByRole('button', { name: /Share/u }));

    // Nothing was found, so the review is recorded without a click. When that
    // fails the dialog says why and offers to try again.
    const dialog = await screen.findByRole('dialog');
    expect(await screen.findByRole('alert')).toHaveTextContent('This session has changed since the scan');
    expect(dialog).toContainElement(screen.getByRole('button', { name: 'Continue' }));
  });
});

describe('a hidden thinking block', () => {
  it('reveals thinking when the button offering to is pressed', async () => {
    // This was a <button> with no handler that told the reader to go and press
    // something else. It was focusable, announced as a button, and did nothing.
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
    const user = userEvent.setup();
    render(view());

    expect(screen.queryByText('Weighing two parsers')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Thinking hidden/u }));

    expect(screen.getByText('Weighing two parsers')).toBeInTheDocument();
  });
});

describe('files in an archived session', () => {
  it('distinguishes plain extracted text from references and limits original links to the provider', async () => {
    const { session } = detail();
    const chat = '00000000-0000-4000-8000-000000000001';
    const mapped = mapSessionDetail(session, [{
      session, nextCursor: 'later', turns: [{
        id: 'one', parentId: null, role: 'user', ordinal: 1, createdAt: session.updatedAt,
        blocks: [
          { id: 'a', kind: 'attachment', name: '../page.html', mimeType: 'text/html', text: '<em>Document</em>' },
          { id: 'b', kind: 'attachment', name: 'Paste.txt', data: { referenceOnly: true, chatgptConversationId: chat, size: 11977 } },
          { id: 'c', kind: 'attachment', name: 'Link.txt', text: 'hidden', data: { referenceOnly: true, chatgptConversationId: 'https://example.invalid' } },
        ],
      }],
    }]);
    const user = userEvent.setup();
    render(<SessionFiles turns={mapped.turns} more={mapped.nextCursor !== null} />);
    await user.click(screen.getByText('Files (3)'));
    expect(screen.getByText(/Loaded messages only/u)).toBeInTheDocument();
    expect(screen.getAllByText('Only the file reference was archived.')).toHaveLength(2);
    expect(screen.getByText(/11,977 bytes/u)).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://chatgpt.com/c/' + chat);
    expect(screen.queryByText('<em>Document</em>')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Preview text' }));
    expect(screen.getByText('<em>Document</em>')).toBeInTheDocument();
    expect(screen.queryByText('hidden')).toBeNull();
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const blob = vi.fn(() => 'blob:local');
    const original = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    URL.createObjectURL = blob;
    try {
      await user.click(screen.getByRole('button', { name: 'Download extracted text' }));
      expect(blob).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/plain;charset=utf-8' }));
      expect(save.mock.instances[0]).toHaveProperty('download', '_page.html.extracted.txt');
    } finally {
      if (original) Object.defineProperty(URL, 'createObjectURL', original);
      else Reflect.deleteProperty(URL, 'createObjectURL');
    }
  });
});

describe('attachment files the archive holds, or does not', () => {
  function attachments() {
    const { session } = detail();
    return mapSessionDetail(session, [{
      session, nextCursor: null, turns: [{
        id: 'one', parentId: null, role: 'user', ordinal: 1, createdAt: session.updatedAt,
        blocks: [
          { id: 'kept', kind: 'attachment', name: 'notes.pdf', mimeType: 'application/pdf', artifactRef: 'file-1', data: { referenceOnly: true, archived: true } },
          { id: 'lost', kind: 'attachment', name: 'photo.png', mimeType: 'image/png', artifactRef: 'file-2', data: { referenceOnly: true, archived: false } },
        ],
      }],
    }]);
  }

  it('links an archived file to the download endpoint and labels a missing one, guessing nothing', async () => {
    const mapped = attachments();
    const user = userEvent.setup();
    render(<SessionFiles turns={mapped.turns} more={false} />);
    await user.click(screen.getByText('Files (2)'));

    expect(screen.getByText(/1 archived/u)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Download file' });
    expect(link.getAttribute('href')).toMatch(/\/sessions\/s-1\/attachments\/kept$/u);
    expect(screen.getAllByRole('link', { name: 'Download file' })).toHaveLength(1);
    expect(screen.getByText('Not archived')).toBeInTheDocument();
    expect(screen.queryByText('Only the file reference was archived.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview text' })).toBeNull();
  });

  it('saves the downloaded bytes under the name the server gave', async () => {
    const mapped = attachments();
    const fetched = vi.spyOn(memoarApi, 'downloadAttachment').mockResolvedValue({ blob: new Blob(['%PDF']), filename: 'notes – final.pdf' });
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const original = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    URL.createObjectURL = vi.fn(() => 'blob:local');
    try {
      const user = userEvent.setup();
      render(<SessionFiles turns={mapped.turns} more={false} />);
      await user.click(screen.getByText('Files (2)'));
      await user.click(screen.getByRole('link', { name: 'Download file' }));

      expect(fetched).toHaveBeenCalledWith('/sessions/s-1/attachments/kept');
      expect(save.mock.instances.at(-1)).toHaveProperty('download', 'notes _ final.pdf');
    } finally {
      if (original) Object.defineProperty(URL, 'createObjectURL', original);
      else Reflect.deleteProperty(URL, 'createObjectURL');
    }
  });

  it('says Not archived when the file went missing after the page loaded', async () => {
    const mapped = attachments();
    vi.spyOn(memoarApi, 'downloadAttachment').mockRejectedValue(new MemoarApiError(404, 'Attachment not archived', { code: 'not_archived' }));
    const user = userEvent.setup();
    render(<SessionFiles turns={mapped.turns} more={false} />);
    await user.click(screen.getByText('Files (2)'));
    await user.click(screen.getByRole('link', { name: 'Download file' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Not archived');
  });
});

describe('web chat handoff', () => {
  it.each([
    ['chatgpt-web', 'Claude', 'https://claude.ai/new'],
    ['claude-web', 'ChatGPT', 'https://chatgpt.com/'],
  ])('keeps the destination available after copying from %s', async (source, destination, url) => {
    const data = detail();
    data.session.source = source;
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
    const body = JSON.stringify({ sessions: [{ id: data.session.id, turns: [
      { role: 'user', blocks: [{ kind: 'text', text: 'Check the backup' }] },
      { role: 'assistant', blocks: [{ kind: 'text', text: 'Restored' }, { kind: 'thinking', text: 'hidden' }] },
    ] }] });
    const exported = vi.spyOn(memoarApi, 'exportSession').mockResolvedValue({ body, contentType: 'application/json', filename: 'test.json' });
    const user = userEvent.setup();
    render(view(data));
    await user.click(screen.getByRole('button', { name: /Continue in/u }));
    expect(screen.getByRole('link', { name: 'Open ' + destination })).toHaveAttribute('href', url);
    await user.click(screen.getByRole('button', { name: 'Review messages' }));
    const preview = await screen.findByRole('textbox', { name: /Messages to transfer/u });
    expect((preview as HTMLTextAreaElement).value).toContain('Restored');
    await user.click(screen.getByRole('button', { name: 'Copy messages' }));
    const text = await navigator.clipboard.readText();
    expect(text).toContain('Check the backup');
    expect(text).not.toContain('hidden');
    expect(exported).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Open ' + destination })).toHaveAttribute('href', url);
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('blocked'));
    await user.click(screen.getByRole('button', { name: 'Copy messages' }));
    expect(await screen.findByText(/copy it manually/u)).toBeInTheDocument();
    expect(preview).toHaveValue(text);
  });
});
describe('native delivery', () => {
  it.each(['queued', 'ready', 'failed', 'mismatch', 'refused'] as const)('handles a %s job on the chosen computer', async (state) => {
    const data = detail();
    data.session.workspace = '/home/[REDACTED_USER]/project';
    const machines = ['one', 'two'].map((id) => ({
      id, name: id, platform: 'darwin', status: 'online' as const, lastSeenAt: null, agentVersion: '1', sources: [],
    }));
    const ready = {
      id: 'job', sessionId: data.session.id, target: 'codex' as const, status: 'ready' as const,
      report: {}, createdAt: data.session.updatedAt, resumeCommand: 'codex resume example',
    };
    vi.spyOn(memoarApi, 'listAnnotations').mockResolvedValue({ items: [] });
    const create = vi.spyOn(memoarApi, 'requestConversion').mockResolvedValue({
      ...ready, status: state === 'queued' || state === 'failed' ? state : 'ready',
      sessionId: state === 'mismatch' ? 'different' : ready.sessionId,
    });
    const poll = vi.spyOn(memoarApi, 'getConversion').mockResolvedValue(ready);
    const send = vi.spyOn(memoarApi, 'materializeConversion').mockResolvedValue(undefined);
    if (state === 'refused') send.mockRejectedValue(new Error('Machine unavailable'));
    const user = userEvent.setup();
    render(<SessionPane detail={data} machines={machines} collections={[]} onChanged={vi.fn()} onDeleted={vi.fn()} onBack={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Continue in/u }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Open on' }), 'two');
    await user.click(screen.getByRole('radio', { name: /Codex/u }));
    const start = screen.getByRole('button', { name: 'Start native conversion' });
    expect(start).toBeDisabled();
    await user.type(screen.getByLabelText('Project folder on two'), '/work/demo');
    await user.click(start);
    expect(create).toHaveBeenCalledWith(data.session.id, 'codex', '/work/demo');
    if (state === 'queued') {
      expect(send).not.toHaveBeenCalled();
      expect(start).toBeDisabled();
    }
    if (state === 'failed' || state === 'mismatch' || state === 'refused') {
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(state === 'refused' ? 1 : 0);
      expect(screen.queryByText(ready.resumeCommand)).toBeNull();
      return;
    }
    expect(await screen.findByText(/Queued for two/u, {}, { timeout: 5000 })).toBeVisible();
    expect(poll).toHaveBeenCalledTimes(state === 'queued' ? 1 : 0);
    expect(send).toHaveBeenCalledExactlyOnceWith('job', 'two');
    expect(screen.getByText(ready.resumeCommand)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delivery queued' })).toBeDisabled();
  });
});
