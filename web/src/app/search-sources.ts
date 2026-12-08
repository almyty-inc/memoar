import { useMemo, useRef } from 'react';
import { fuzzyScore, type Command, type LiveSource } from '../components/command-search';
import { memoarApi } from '../lib/api';
import { projectName } from '../lib/projects';
import type { MemoryDocument, MemoryFact, SessionSummary, ViewId } from '../lib/types';
import { sessionCommand } from './commands';

/** Sessions the box lists from a full-text search. The Search page has the rest. */
const SESSION_HITS = 6;
const MEMORY_HITS = 5;
/** How long the memory list is reused before it is asked for again. */
const MEMORY_TTL_MS = 60_000;

interface MemoryEntries { documents: MemoryDocument[]; facts: MemoryFact[] }

/** The first line of a fact, short enough for one row. */
function factLine(markdown: string): string {
  const line = markdown.split('\n').map((part) => part.replace(/^[#>*\-\s]+/u, '').trim()).find(Boolean) ?? '';
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
}

/** Memory files and saved facts that match a query, best first. */
export function memoryCommands(entries: MemoryEntries, query: string, openMemory: () => void): Command[] {
  const scored: Array<{ command: Command; score: number }> = [];
  for (const document of entries.documents) {
    const score = fuzzyScore(query, `${document.title} ${document.path}`);
    if (score === null) continue;
    scored.push({ score, command: { id: `memory-${document.id}`, group: 'Memory', label: () => document.title, detail: document.path, matchLabel: true, run: openMemory } });
  }
  const phrase = query.trim().toLocaleLowerCase();
  for (const fact of entries.facts) {
    const text = `${fact.topic ?? ''} ${fact.markdown}`.toLocaleLowerCase();
    const at = text.indexOf(phrase);
    if (at < 0) continue;
    const detail = fact.workspace ? projectName(fact.workspace) : fact.sessionTitle ?? 'Saved fact';
    scored.push({ score: 500 - at, command: { id: `fact-${fact.id}`, group: 'Memory', label: () => factLine(fact.markdown), detail, run: openMemory } });
  }
  return scored.sort((left, right) => right.score - left.score).slice(0, MEMORY_HITS).map(({ command }) => command);
}

/**
 * What the search box asks the archive for as the reader types: sessions by
 * their text, through the same search the Search page uses, and memory files
 * and saved facts. Memory is fetched once and reused for a minute.
 */
export function useSearchSources(enabled: boolean, openSession: (session: SessionSummary) => void, navigate: (view: ViewId) => void): LiveSource[] {
  const memory = useRef<{ at: number; entries: Promise<MemoryEntries> } | null>(null);
  return useMemo(() => {
    if (!enabled) return [];
    const sessions: LiveSource = async (query) => {
      const found = await memoarApi.search(query);
      return found.items.slice(0, SESSION_HITS).map((session) => sessionCommand(session, openSession));
    };
    const memoryHits: LiveSource = async (query) => {
      const now = Date.now();
      if (!memory.current || now - memory.current.at > MEMORY_TTL_MS) {
        const entries = Promise.all([
          memoarApi.listMemory().then((result) => result.items).catch(() => []),
          memoarApi.listMemoryFacts().then((result) => result.items).catch(() => []),
        ]).then(([documents, facts]) => ({ documents, facts }));
        memory.current = { at: now, entries };
      }
      return memoryCommands(await memory.current.entries, query, () => navigate('memory'));
    };
    return [sessions, memoryHits];
  }, [enabled, openSession, navigate]);
}
