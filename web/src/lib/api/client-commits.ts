import type { CommitArchive, CommitLink, CommitLinkMatch } from '../commit-links';
import { MemoryFactsApi } from './client-memory';
import { mapSession } from './mappers';
import type { WireSessionSummary } from './wire';

/** The commits a session produced, and the sessions behind a commit. */
export class CommitLinksApi extends MemoryFactsApi {
  readonly commitLinks: CommitArchive = {
    forSession: async (sessionId) => {
      this.requireArchive();
      const path = `/sessions/${encodeURIComponent(sessionId)}/commits`;
      return (await this.request<{ items: CommitLink[] }>(path)).items;
    },
    forCommit: async (commitSha): Promise<CommitLinkMatch[]> => {
      this.requireArchive();
      const response = await this.request<{ items: { link: CommitLink; session: WireSessionSummary }[] }>(
        `/commit-links?commit=${encodeURIComponent(commitSha)}`,
      );
      return response.items.map((item) => ({ link: item.link, session: mapSession(item.session) }));
    },
  };
}
