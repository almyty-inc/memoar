import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicSessionView } from '../../lib/public-share';
import { PublicSessionPage } from './PublicSessionPage';
import { publicSlug } from './public-route';

const VIEW: PublicSessionView = {
  title: 'Fix the flaky upload test', agent: 'claude-code', project: 'acme-api',
  createdAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:10:00.000Z', turnCount: 2,
  tokens: { input: 1200, output: 300 }, models: ['claude-opus'],
  turns: [
    { id: 't-1', role: 'user', createdAt: '2026-12-01T09:00:00.000Z', blocks: [{ id: 'b-1', kind: 'text', text: 'please fix the upload test' }] },
    { id: 't-2', role: 'assistant', createdAt: '2026-12-01T09:01:00.000Z', blocks: [
      { id: 'b-2', kind: 'tool_call', name: 'Bash', text: 'npm test' },
      { id: 'b-3', kind: 'text', text: 'Fixed by awaiting the upload.' },
    ] },
  ],
  publishedAt: '2026-12-01T10:00:00.000Z',
  allowIndexing: false,
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => { vi.unstubAllGlobals(); document.head.innerHTML = ''; });

describe('a public session page', () => {
  it('renders signed out, with the facts, the conversation and a folded tool call', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, VIEW));
    vi.stubGlobal('fetch', fetchMock);
    render(<PublicSessionPage slug="slug-1" apiBase="https://api.example.test/v1" />);

    expect(await screen.findByRole('heading', { name: 'Fix the flaky upload test' })).toBeInTheDocument();
    expect(screen.getByText('acme-api')).toBeInTheDocument();
    expect(screen.getByText('2 turns')).toBeInTheDocument();
    expect(screen.getByText('Fixed by awaiting the upload.')).toBeInTheDocument();
    expect(screen.getByText('Ran Bash').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('link', { name: /Shared with memoar/u })).toHaveAttribute('href', 'https://memoar.dev');
    // No credentials go with the request: a visitor is not signed in here.
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.test/v1/public/sessions/slug-1');
    expect(JSON.stringify(init.headers)).not.toMatch(/Authorization/iu);
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
  });

  it('lets search engines in only when the owner allowed it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, { ...VIEW, allowIndexing: true })));
    render(<PublicSessionPage slug="slug-1" apiBase="https://api.example.test/v1" />);
    await screen.findByRole('heading', { name: 'Fix the flaky upload test' });
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'index, follow');
  });

  it('opens a private share link made before public pages', async () => {
    const session = {
      title: 'An older shared session', source: { tool: 'codex' }, workspace: { path: '/w/memoar' },
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', models: [], tokenTotals: { input: 1, output: 1 },
      turns: [{ id: 't-1', role: 'user', createdAt: '2026-11-01T00:00:00.000Z', blocks: [
        { id: 'b-1', kind: 'text', text: 'hello' }, { id: 'b-2', kind: 'thinking', text: 'secret thoughts' },
      ] }],
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(json(404, { title: 'Not found' }))
      .mockResolvedValueOnce(json(200, { session, permission: 'viewer' })));
    render(<PublicSessionPage slug="token-1" apiBase="https://api.example.test/v1" />);
    expect(await screen.findByRole('heading', { name: 'An older shared session' })).toBeInTheDocument();
    expect(screen.queryByText('secret thoughts')).not.toBeInTheDocument();
  });

  it('says plainly when the page is gone', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(404, { title: 'Not found' })));
    render(<PublicSessionPage slug="gone" apiBase="https://api.example.test/v1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/unpublished or expired/u);
  });

  it('is found at /s/<slug> and nowhere else', () => {
    expect(publicSlug('/s/abc_-1')).toBe('abc_-1');
    expect(publicSlug('/s/abc/')).toBe('abc');
    expect(publicSlug('/sessions/abc')).toBeNull();
    expect(publicSlug('/s/')).toBeNull();
  });
});
