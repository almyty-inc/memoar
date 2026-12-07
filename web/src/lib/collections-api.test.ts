import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoarApiClient } from './api';

const ARCHIVE = 'https://archive.test/v1';
const COLLECTION = { id: 'c-1', name: 'Retrieval quality', sessionCount: 2, updatedAt: '2026-12-01T10:00:00Z' };

function stub(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(status === 204 ? new Response(null, { status }) : Response.json(body, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof stub>) {
  const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url: new URL(input), method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : undefined };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('the collections API', () => {
  it('adds several sessions in one request', async () => {
    const fetchMock = stub(COLLECTION);
    const updated = await new MemoarApiClient(ARCHIVE).addSessionsToCollection('c-1', ['s-1', 's-2']);
    const sent = call(fetchMock);
    expect(sent.url.pathname).toBe('/v1/collections/c-1/sessions');
    expect(sent.method).toBe('POST');
    expect(sent.body).toEqual({ sessionIds: ['s-1', 's-2'] });
    expect(updated).toMatchObject({ id: 'c-1', sessionCount: 2, description: '' });
  });

  it('renames with PATCH and sends only what changed', async () => {
    const fetchMock = stub({ ...COLLECTION, name: 'Ranking' });
    const updated = await new MemoarApiClient(ARCHIVE).updateCollection('c-1', { name: 'Ranking' });
    const sent = call(fetchMock);
    expect(sent.method).toBe('PATCH');
    expect(sent.url.pathname).toBe('/v1/collections/c-1');
    expect(sent.body).toEqual({ name: 'Ranking' });
    expect(updated.name).toBe('Ranking');
  });

  it('deletes a collection', async () => {
    const fetchMock = stub(null, 204);
    await new MemoarApiClient(ARCHIVE).deleteCollection('c-1');
    const sent = call(fetchMock);
    expect(sent.method).toBe('DELETE');
    expect(sent.url.pathname).toBe('/v1/collections/c-1');
  });

  it('lists collections', async () => {
    stub({ items: [COLLECTION] });
    const listed = await new MemoarApiClient(ARCHIVE).listCollections();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ ...COLLECTION, description: '' });
  });

  it('carries list filters into a search', async () => {
    const fetchMock = stub({ items: [], nextCursor: null, aggregations: {}, meta: { requestedMode: 'hybrid', effectiveMode: 'hybrid' } });
    await new MemoarApiClient(ARCHIVE).search('ranking bug', { agent: 'codex', workspace: '/w/app', from: '2026-11-01T00:00:00.000Z' });
    const { url } = call(fetchMock);
    expect(url.pathname).toBe('/v1/search');
    expect(url.searchParams.get('q')).toBe('ranking bug');
    expect(url.searchParams.get('agent')).toBe('codex');
    expect(url.searchParams.get('workspace')).toBe('/w/app');
    expect(url.searchParams.get('from')).toBe('2026-11-01T00:00:00.000Z');
  });
});
