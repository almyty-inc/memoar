import type { FileArchive, PrivateFile } from '../coding-files';
import { encodeSourcePath } from './source-path';
import { ApiClientCore } from './client-core';
import { sourceLabel } from '../source-labels';
import { MemoarApiError, problemError } from './errors';
import { appendSessionChunk, mapAggregation, mapCollection, mapMachine, mapSession, mapSessionDetail } from './mappers';
import type {
  ListResponse,
  WireCollection,
  WireMachine,
  WireRelatedSessions,
  WireSearchResponse,
  WireSessionChunk,
  WireSessionFacets,
  WireSessionListResponse,
  WireShareGrant,
  WireTimelineResponse,
  WireTransfer,
} from './wire';
import type {
  ApiKey,
  DashboardState,
  RelatedSessions,
  SearchResponse,
  SessionDetailData,
  SessionStats,
  SessionSummary,
  TimelineGroup,
} from '../types';

/**
 * Turns in the first page of a transcript, and in each page after it.
 *
 * A first page of 200 turns was up to 650 KB of tool output, fetched and drawn
 * before the reader saw a line. Fifty fill the pane; the rest arrive as the
 * reader scrolls.
 */
/** The file name a `Content-Disposition` gives, preferring the UTF-8 form. */
export function dispositionFileName(disposition: string | null): string | null {
  if (!disposition) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim());
    } catch {
      // Not valid percent-encoding: fall back to the quoted form.
    }
  }
  return /filename="([^"]*)"/iu.exec(disposition)?.[1] ?? null;
}

export const FIRST_PAGE_TURNS = 50;
export const NEXT_PAGE_TURNS = 100;

/** What the session list can be narrowed by. `from` is an ISO date-time. */
export interface SessionQuery {
  agent?: string;
  /** One folder, or every folder of a project. The archive matches any. */
  workspace?: string | string[];
  from?: string;
}

export interface TimelinePage {
  groups: TimelineGroup[];
  total: number;
  nextCursor: string | null;
}

/** Sessions by the day they were last updated, in the order they arrived. */
export function groupByDay(sessions: SessionSummary[]): TimelineGroup[] {
  const byDate = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    const date = session.updatedAt.slice(0, 10);
    byDate.set(date, [...(byDate.get(date) ?? []), session]);
  }
  return [...byDate].map(([date, grouped]) => ({ date, sessions: grouped }));
}

function privateFilePath(session: string, digest?: string) {
  const base = '/sessions/' + encodeURIComponent(session) + '/files';
  return digest ? base + '/' + encodeURIComponent(digest) : base;
}

export class SessionsApi extends ApiClientCore {
  readonly privateFiles: FileArchive = {
    list: async (id) => (await this.request<{ items: PrivateFile[] }>(privateFilePath(id))).items,
    upload: async (id, file, kind) => {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const sha = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      return this.request<PrivateFile>(privateFilePath(id, sha) + '?kind=' + kind, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', 'x-memoar-file-name': encodeSourcePath(file.name) },
        body: file,
      });
    },
    download: async (id, file) => {
      const response = await this.fetchWithAuth(privateFilePath(id, file.id), { headers: { Accept: 'application/octet-stream' } });
      if (!response.ok) throw await problemError(response);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = file.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
    remove: (id, file) => this.request<void>(privateFilePath(id, file.id), { method: 'DELETE' }),
  };

  async loadTimelinePage(cursor: string | null = null, limit = 30): Promise<TimelinePage> {
    this.requireArchive();
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    const response = await this.request<WireTimelineResponse>(`/sessions/timeline?${query.toString()}`);
    return {
      groups: response.groups.map((group) => ({ date: group.date, sessions: group.sessions.map(mapSession) })),
      total: response.total,
      nextCursor: response.nextCursor,
    };
  }

  /**
   * One page of the sessions a filter matches, answered by the archive.
   *
   * The timeline endpoint takes no filters, so a filtered list reads the
   * session list instead and groups it by day the way the timeline does.
   */
  async listSessions(filter: SessionQuery, cursor: string | null = null, limit = 50): Promise<TimelinePage> {
    this.requireArchive();
    const query = new URLSearchParams({ limit: String(limit) });
    if (filter.agent) query.set('agent', filter.agent);
    for (const workspace of [filter.workspace ?? []].flat()) query.append('workspace', workspace);
    if (filter.from) query.set('from', filter.from);
    if (cursor) query.set('cursor', cursor);
    const response = await this.request<WireSessionListResponse>(`/sessions?${query.toString()}`);
    return { groups: groupByDay(response.items.map(mapSession)), total: response.total, nextCursor: response.nextCursor };
  }

  /** Every agent and project in the archive, for the list filters to offer. */
  async sessionFacets(): Promise<WireSessionFacets> {
    this.requireArchive();
    return this.request<WireSessionFacets>('/sessions/facets');
  }

  async loadDashboard(): Promise<DashboardState> {
    this.requireArchive();
    const timeline = await this.loadTimelinePage();
    const sessions = timeline.groups.flatMap((group) => group.sessions);
    const sessionTitles = new Map(sessions.map((session) => [session.id, session.title]));
    const [collections, grants, transfers, machines, apiKeys, account] = await Promise.all([
      this.request<ListResponse<WireCollection>>('/collections'),
      this.request<ListResponse<WireShareGrant>>('/sharing/links'),
      this.request<ListResponse<WireTransfer>>('/sharing/transfers'),
      this.request<ListResponse<WireMachine>>('/machines'),
      this.request<ListResponse<ApiKey>>('/auth/api-keys'),
      // Who is signed in decides which way a transfer points. An identity this
      // request cannot get leaves every transfer outgoing, which is what the
      // page already did; it must not cost the rest of the dashboard.
      this.currentUser().catch(() => null),
    ]);
    const self = account?.email.toLocaleLowerCase() ?? null;
    return {
      timeline: timeline.groups,
      archivedSessions: timeline.total,
      nextTimelineCursor: timeline.nextCursor,
      collections: collections.items.map(mapCollection),
      grants: grants.items.map((grant) => ({
        ...grant,
        sessionTitle: sessionTitles.get(grant.sessionId) ?? grant.sessionId,
        expiresAt: grant.expiresAt ?? null,
      })),
      transfers: transfers.items.map((transfer) => ({
        ...transfer,
        sessionTitle: sessionTitles.get(transfer.sessionId) ?? transfer.sessionId,
        /*
          A transfer addressed to this account is one coming in. This tested
          for `@local.invalid`, a domain that exists only in a development
          fixture, so a real incoming transfer rendered as outgoing — "To
          bob@…", no Accept button — and the accept and decline branch could
          never appear for anybody.
        */
        direction: self !== null && transfer.recipientEmail.toLocaleLowerCase() === self ? 'incoming' : 'outgoing',
      })),
      machines: machines.items.map(mapMachine),
      apiKeys: apiKeys.items,
    };
  }

  async search(query: string, filter: SessionQuery = {}): Promise<SearchResponse> {
    // An empty query used to be sent as the literal word "session", so asking
    // for nothing returned results for something — the same shape as the page
    // that opened with a developer's test query already executed. The caller
    // guards against this too; a client that quietly substitutes a phrase
    // nobody typed should not need one.
    //
    // Checked before the endpoint, because whether the argument makes sense
    // does not depend on where it would have been sent.
    const phrase = query.trim();
    if (phrase === '') throw new Error('A search needs a phrase.');
    this.requireArchive();
    const parameters = new URLSearchParams({ q: phrase, mode: 'hybrid', limit: '50' });
    if (filter.agent) parameters.set('agent', filter.agent);
    // Search matches one folder as a substring. Of a project's folders the
    // shortest is usually the repository, which its worktrees sit inside.
    const workspace = Array.isArray(filter.workspace)
      ? [...filter.workspace].sort((left, right) => left.length - right.length)[0]
      : filter.workspace;
    if (workspace) parameters.set('workspace', workspace);
    if (filter.from) parameters.set('from', filter.from);
    const response = await this.request<WireSearchResponse>(`/search?${parameters.toString()}`);
    const items = response.items.map(mapSession);
    return {
      items,
      nextCursor: response.nextCursor,
      aggregations: {
        agents: mapAggregation(response.aggregations.agents, sourceLabel),
        workspaces: mapAggregation(response.aggregations.workspaces),
      },
      meta: response.meta,
    };
  }

  /**
   * By id: a session opened from its own URL has no summary to start from.
   *
   * Only the first chunk. Fetching every chunk before drawing anything meant
   * about 150 requests in a row for a 30,000-turn session, each of which had
   * the server read the whole session again. The rest is `getMoreTurns`, as
   * the reader scrolls.
   */
  async getSession(session: Pick<SessionSummary, 'id'>): Promise<SessionDetailData> {
    this.requireArchive();
    const chunk = await this.request<WireSessionChunk>(`/sessions/${session.id}?chunkSize=${FIRST_PAGE_TURNS}`);
    return mapSessionDetail(mapSession(chunk.session), [chunk]);
  }

  /** The next chunk of a session that is already open. */
  async getMoreTurns(detail: SessionDetailData): Promise<SessionDetailData> {
    if (!detail.nextCursor) return detail;
    const chunk = await this.request<WireSessionChunk>(
      `/sessions/${detail.session.id}?chunkSize=${NEXT_PAGE_TURNS}&cursor=${encodeURIComponent(detail.nextCursor)}`,
    );
    return appendSessionChunk(detail, chunk);
  }

  /** Every part of the session's conversation, oldest first, and the sub-agents it ran. */
  async relatedSessions(sessionId: string): Promise<RelatedSessions> {
    this.requireArchive();
    const related = await this.request<WireRelatedSessions>(`/sessions/${sessionId}/related`);
    return { chain: related.chain.map(mapSession), subagents: related.subagents.map(mapSession) };
  }

  /**
   * Whole-session figures for the header: tokens, prompts, tool calls,
   * active time. Null from an archive that does not compute them, so the page
   * counts what it has loaded instead.
   */
  async getSessionStats(sessionId: string): Promise<SessionStats | null> {
    this.requireArchive();
    try {
      const stats = await this.request<Omit<SessionStats, 'complete'>>(`/sessions/${sessionId}/stats`);
      return { ...stats, complete: true };
    } catch {
      return null;
    }
  }

  async completeRedactionReview(sessionId: string): Promise<{ id: string; maskCount: number }> {
    this.requireArchive();
    return this.request<{ id: string; maskCount: number }>(`/sessions/${sessionId}/redaction-reviews`, { method: 'POST' });
  }

  deleteSession(sessionId: string): Promise<void> {
    return this.request<void>(`/sessions/${sessionId}`, { method: 'DELETE' });
  }

  /**
   * Exports a session as a file. The response carries the filename the server
   * chose, so the download is named by the archive rather than by the browser
   * guessing from a URL.
   */
  async exportSession(sessionId: string, format: 'canonical' | 'markdown' = 'canonical'): Promise<{ filename: string; body: string; contentType: string }> {
    const response = await this.fetchWithAuth(`/sessions/${sessionId}/export?format=${format}`);
    if (!response.ok) throw await problemError(response);
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disposition);
    return {
      filename: match?.[1] ?? `${sessionId}.json`,
      body: await response.text(),
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
    };
  }
  /**
   * A short-lived storage URL for an archived attachment, from the path its
   * block carries. Asked for as JSON: the storage bucket does not allow this
   * origin by CORS, so the browser navigates to the URL instead of fetching
   * it. The URL names the file and its type itself.
   */
  async attachmentUrl(path: string): Promise<string> {
    const response = await this.fetchWithAuth(path, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw await problemError(response);
    const body = (await response.json()) as { url?: unknown };
    if (typeof body.url !== 'string') throw new MemoarApiError(502, 'The archive returned no download URL');
    return body.url;
  }
}
