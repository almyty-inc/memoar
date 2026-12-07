import { useEffect, useMemo, useState } from 'react';
import { Button, plural } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { directoryOf, parseFrontmatter, parseIndex, resolveRelative } from '../../lib/memory-markdown';
import type { MemoryDocument } from '../../lib/types';
import { ChangedAt } from './ChangedAt';
import type { MemoryItem } from './memory-catalog';
import { folderEntries, MEMORY_TYPE_ORDER, typeLabel, type FolderEntry } from './folder-entries';

type Folder = Extract<MemoryItem, { type: 'folder' }>;

async function currentText(document: MemoryDocument): Promise<string> {
  const { revisions } = await memoarApi.getMemory(document.id);
  return revisions.find((revision) => revision.contentHash === document.contentHash)?.text ?? revisions[0]?.text ?? '';
}

/**
 * A Claude Code memory folder, read as what it is: a list of facts the agent
 * keeps for one project, each with a type, and an index that points at them.
 */
export function MemoryFolderPane({ folder, machineName, onOpen, onNames }: {
  folder: Folder;
  machineName: string | undefined;
  onOpen: (documentId: string) => void;
  /** Frontmatter names, so `[[name]]` links in any entry can be followed. */
  onNames: (names: Map<string, string>) => void;
}) {
  const [texts, setTexts] = useState<Map<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    // The parent keys this pane by folder, so a new folder starts fresh.
    let cancelled = false;
    const all = [...folder.documents, ...(folder.index ? [folder.index] : [])];
    void Promise.all(all.map(async (document) => [document.id, await currentText(document)] as const))
      .then((loaded) => { if (!cancelled) setTexts(new Map(loaded)); })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'The folder could not be read'); });
    return () => { cancelled = true; };
  }, [folder]);

  const { entries, missing } = useMemo(() => {
    if (!texts) return { entries: [] as FolderEntry[], missing: [] as string[] };
    const index = folder.index ? parseIndex(texts.get(folder.index.id) ?? '') : [];
    const directory = folder.index ? directoryOf(folder.index.path) : folder.folder;
    const indexed = new Map(index.map((entry) => [resolveRelative(directory, entry.target), entry]));
    const known = new Set(folder.documents.map((document) => document.path));
    return {
      entries: folderEntries(folder.documents, texts, indexed),
      missing: [...indexed.entries()].filter(([path]) => !known.has(path)).map(([, entry]) => entry.title),
    };
  }, [texts, folder]);

  useEffect(() => {
    if (!texts) return;
    const names = new Map<string, string>();
    for (const document of folder.documents) {
      const name = parseFrontmatter(texts.get(document.id) ?? '').fields.name;
      if (name) names.set(name, document.id);
    }
    onNames(names);
  }, [texts, folder, onNames]);

  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const entry of entries) result.set(entry.type, (result.get(entry.type) ?? 0) + 1);
    return result;
  }, [entries]);
  const wanted = query.trim().toLocaleLowerCase();
  const shown = entries.filter((entry) => (type === 'all' || entry.type === type)
    && (!wanted || `${entry.title} ${entry.hook}`.toLocaleLowerCase().includes(wanted)));
  const types = MEMORY_TYPE_ORDER.filter((value) => counts.has(value));

  return (
    <article className="memory-detail" aria-label="Claude Code memory">
      <header className="memory-detail-head">
        <div className="memory-detail-title">
          <h2>Claude Code memory</h2>
          <div className="memory-detail-actions" role="group" aria-label="Folder actions">
            {folder.index ? <Button size="sm" variant="ghost" onClick={() => onOpen(folder.index!.id)}>Index file</Button> : null}
          </div>
        </div>
        <p className="memory-detail-meta">
          <span className="tag" title={folder.project.path ?? folder.folder}>{folder.project.name}</span>
          <span className="tag">Claude Code</span>
          {machineName ? <span>{machineName}</span> : null}
          <span>{plural(folder.documents.length, 'entry', 'entries')}</span>
          {folder.changedAt ? <ChangedAt at={folder.changedAt} /> : null}
        </p>
        <p className="meta">What Claude Code wrote down for itself in this project. It reads the index at the start of every session and opens an entry when the index points to it.</p>
      </header>

      {error ? <p role="alert" className="error-note">{error}</p> : null}
      {!texts && !error ? <p className="loading-line" role="status">Reading entries</p> : null}

      {texts ? (
        <>
          <div className="list-toolbar">
            <div className="chips" role="group" aria-label="Filter by type">
              <button type="button" className="chip" aria-pressed={type === 'all'} onClick={() => setType('all')}>All <span className="meta">{entries.length}</span></button>
              {types.map((value) => (
                <button key={value} type="button" className="chip" aria-pressed={type === value} onClick={() => setType(type === value ? 'all' : value)}>
                  {typeLabel(value)} <span className="meta">{counts.get(value)}</span>
                </button>
              ))}
            </div>
            <input className="filter-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search entries" aria-label="Search entries" />
          </div>
          {types.filter((value) => type === 'all' || value === type).map((value) => {
            const group = shown.filter((entry) => entry.type === value);
            if (group.length === 0) return null;
            return (
              <section key={value} className="memory-entries" aria-label={typeLabel(value)}>
                <h3>{typeLabel(value)}</h3>
                <ul className="row-list">
                  {group.map((entry) => (
                    <li key={entry.document.id}>
                      <button type="button" className="row memory-entry" onClick={() => onOpen(entry.document.id)}>
                        <span className="memory-title">{entry.title}</span>
                        {entry.hook ? <span className="meta">{entry.hook}</span> : null}
                        <span className="row-meta"><ChangedAt document={entry.document} /></span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {shown.length === 0 ? <p className="meta">No entries match.</p> : null}
          {missing.length > 0 ? (
            <section className="memory-entries" aria-label="Broken index links">
              <h3>Listed in the index, not captured</h3>
              <ul className="inline-list">{missing.map((title) => <li key={title} className="broken-link">{title}</li>)}</ul>
            </section>
          ) : null}
        </>
      ) : null}
    </article>
  );
}
