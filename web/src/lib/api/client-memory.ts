import type { FactProposal, MemoryFact, MemoryFactInput, MemoryFactKind } from '../types';
import { ProjectsApi } from './client-projects';

/** Facts saved from sessions, and draft facts proposed from one. */
export class MemoryFactsApi extends ProjectsApi {
  listMemoryFacts(workspace?: string): Promise<{ items: MemoryFact[] }> {
    this.requireArchive();
    const query = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
    return this.request<{ items: MemoryFact[] }>(`/memory/facts${query}`);
  }

  createMemoryFact(input: MemoryFactInput): Promise<MemoryFact> {
    this.requireArchive();
    return this.request<MemoryFact>('/memory/facts', { method: 'POST', body: JSON.stringify(input) });
  }

  updateMemoryFact(factId: string, update: { markdown?: string; topic?: string; kind?: MemoryFactKind }): Promise<MemoryFact> {
    this.requireArchive();
    return this.request<MemoryFact>(`/memory/facts/${factId}`, { method: 'PATCH', body: JSON.stringify(update) });
  }

  deleteMemoryFact(factId: string): Promise<void> {
    this.requireArchive();
    return this.request<void>(`/memory/facts/${factId}`, { method: 'DELETE' });
  }

  /**
   * Asks the account's provider for draft facts from one session, or from a
   * span of its turns. Saves nothing and spends the distillation budget.
   */
  proposeMemoryFacts(sessionId: string, range: { turnStart?: number; turnEnd?: number } = {}): Promise<FactProposal> {
    this.requireArchive();
    return this.request<FactProposal>(`/distillation/sessions/${sessionId}/proposals`, { method: 'POST', body: JSON.stringify(range) });
  }
}
