import { CommitLinksApi } from './client-commits';
import { mapCollection, mapSession } from './mappers';
import type { ListResponse, WireCollection, WireSessionSummary } from './wire';
import type {
  Annotation,
  Collection,
  MemoryConversionBundle,
  MemoryDialect,
  MemoryDocument,
  MemoryRevision,
  SessionSummary,
} from '../types';

export class MemoarApiClient extends CommitLinksApi {
  listMemory(): Promise<{ items: MemoryDocument[] }> {
    return this.request<{ items: MemoryDocument[] }>('/memory');
  }

  getMemory(documentId: string): Promise<{ document: MemoryDocument; revisions: MemoryRevision[] }> {
    return this.request<{ document: MemoryDocument; revisions: MemoryRevision[] }>(`/memory/${documentId}`);
  }

  /**
   * Records that this person has read what the scanner found in this file.
   *
   * The hash of the version they read goes with it: the capture agent re-reads
   * these on a timer, and the server refuses a review of text that has since
   * changed rather than clearing something nobody looked at.
   */
  reviewMemory(documentId: string, contentHash: string): Promise<MemoryDocument> {
    return this.request<MemoryDocument>(`/memory/${documentId}/redaction-reviews`, {
      method: 'POST',
      body: JSON.stringify({ contentHash }),
    });
  }

  deleteMemory(documentId: string): Promise<void> {
    return this.request<void>(`/memory/${documentId}`, { method: 'DELETE' });
  }

  /**
   * Ports the files one tool reads into another tool's dialect.
   *
   * Nothing is written here: the answer says what would be written and where,
   * and `memoar memory convert --here` is what puts it on a machine. A file the
   * scanner flagged is refused until somebody has reviewed it, which is the
   * same gate the rest of this page is about.
   */
  convertMemory(input: {
    source: string;
    target: MemoryDialect;
    scope: 'global' | 'project';
    workspacePath?: string;
  }): Promise<MemoryConversionBundle> {
    return this.request<MemoryConversionBundle>('/memory/conversions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listAnnotations(sessionId: string): Promise<ListResponse<Annotation>> {
    return this.request<ListResponse<Annotation>>(`/annotations?sessionId=${encodeURIComponent(sessionId)}`);
  }

  createAnnotation(input: { sessionId: string; kind: Annotation['kind']; value: Record<string, unknown> }): Promise<Annotation> {
    return this.request<Annotation>('/annotations', { method: 'POST', body: JSON.stringify(input) });
  }

  deleteAnnotation(annotationId: string): Promise<void> {
    return this.request<void>(`/annotations/${annotationId}`, { method: 'DELETE' });
  }

  addSessionToCollection(collectionId: string, sessionId: string): Promise<void> {
    return this.request<void>(`/collections/${collectionId}/sessions/${sessionId}`, { method: 'PUT' });
  }

  removeSessionFromCollection(collectionId: string, sessionId: string): Promise<void> {
    return this.request<void>(`/collections/${collectionId}/sessions/${sessionId}`, { method: 'DELETE' });
  }

  async listCollectionSessions(collectionId: string): Promise<SessionSummary[]> {
    const page = await this.request<ListResponse<WireSessionSummary>>(`/collections/${collectionId}/sessions`);
    return page.items.map(mapSession);
  }

  async listCollections(): Promise<Collection[]> {
    this.requireArchive();
    const page = await this.request<ListResponse<WireCollection>>('/collections');
    return page.items.map(mapCollection);
  }

  /** Several sessions in one write, so parallel additions cannot drop each other. */
  async addSessionsToCollection(collectionId: string, sessionIds: readonly string[]): Promise<Collection> {
    return mapCollection(await this.request<WireCollection>(`/collections/${collectionId}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionIds }),
    }));
  }

  /** An empty description clears it. A field left out stays as it was. */
  async updateCollection(collectionId: string, changes: { name?: string; description?: string }): Promise<Collection> {
    return mapCollection(await this.request<WireCollection>(`/collections/${collectionId}`, {
      method: 'PATCH',
      body: JSON.stringify(changes),
    }));
  }

  deleteCollection(collectionId: string): Promise<void> {
    return this.request<void>(`/collections/${collectionId}`, { method: 'DELETE' });
  }

  async createCollection(name: string, description: string): Promise<Collection> {
    this.requireArchive();
    return mapCollection(await this.request<WireCollection>('/collections', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }));
  }
}
