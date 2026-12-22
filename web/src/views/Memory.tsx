import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, EmptyState, PageHeader, cn, plural } from '../components/ui';
import { memoarApi } from '../lib/api';
import type { Machine, MemoryDocument, MemoryFact } from '../lib/types';
import { AddFactsModal } from './memory/AddFactsModal';
import { MemoryDetail, type MemorySelection } from './memory/MemoryDetail';
import { MemoryFilters } from './memory/MemoryFilters';
import { MemoryList } from './memory/MemoryList';
import { NO_MEMORY_FILTERS, applyFilters, buildCatalog, catalogTotals, type MemoryFilters as Filters } from './memory/memory-catalog';

/**
 * Memory: what agents read before they start. Instruction files synced from
 * machines, Claude Code's own memory folders, and facts saved from sessions,
 * listed by project on the left with the selected one on the right, the way
 * the session list works.
 */
export function MemoryView({ machines = [], onOpenSession, onConnectAgents }: {
  machines?: Machine[];
  onOpenSession?: ((sessionId: string) => void) | undefined;
  onConnectAgents?: (() => void) | undefined;
}) {
  const [documents, setDocuments] = useState<MemoryDocument[] | null>(null);
  const [facts, setFacts] = useState<MemoryFact[]>([]);
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [filters, setFilters] = useState<Filters>(NO_MEMORY_FILTERS);
  const [selection, setSelection] = useState<MemorySelection | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [factsFailed, setFactsFailed] = useState(false);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      memoarApi.listMemory(),
      memoarApi.listMemoryFacts().catch(() => null),
      memoarApi.sessionFacets().catch(() => null),
    ]).then(([files, saved, facets]) => {
      if (cancelled) return;
      setDocuments(files.items);
      setError(null);
      setFactsFailed(saved === null);
      if (saved) setFacts(saved.items);
      setWorkspaces(facets?.workspaces.map((entry) => entry.path) ?? []);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : 'Memory could not be loaded');
    });
    return () => { cancelled = true; };
  }, [generation]);

  const catalog = useMemo(() => buildCatalog(documents ?? [], facts, workspaces), [documents, facts, workspaces]);
  const shown = useMemo(() => applyFilters(catalog, filters), [catalog, filters]);
  const totals = catalogTotals(catalog);
  const machineNames = useMemo(() => new Map(machines.map((machine) => [machine.id, machine.name])), [machines]);
  const factWorkspaces = useMemo(() => [...new Set([...workspaces, ...facts.flatMap((fact) => (fact.workspace ? [fact.workspace] : []))])].sort(), [workspaces, facts]);
  const selectedProject = catalog.find((item) => item.project.key === filters.project)?.project.path ?? null;

  const replaceDocument = useCallback((document: MemoryDocument) => {
    setDocuments((current) => current?.map((entry) => (entry.id === document.id ? document : entry)) ?? current);
  }, []);
  const dropDocument = useCallback((documentId: string) => {
    setDocuments((current) => current?.filter((entry) => entry.id !== documentId) ?? current);
    setSelection(null);
  }, []);
  const replaceFact = useCallback((fact: MemoryFact) => setFacts((current) => current.map((entry) => (entry.id === fact.id ? fact : entry))), []);
  const dropFact = useCallback((factId: string) => { setFacts((current) => current.filter((entry) => entry.id !== factId)); setSelection(null); }, []);

  const empty = documents !== null && !factsFailed && catalog.length === 0;
  const selectedKey = selection?.type === 'item' ? selection.key : selection?.from ?? null;

  return (
    <div className={cn('split memory-split', selection ? 'split-has-selection' : 'split-empty')}>
      <section className="split-list" aria-label="Memory list">
        <div className="timeline-page">
          <div className="list-top">
            <PageHeader title="Memory" count={documents && !factsFailed ? `${plural(totals.files, 'file')} · ${plural(totals.facts, 'fact')} · ${plural(totals.projects, 'project')}` : undefined}>
              <Button size="sm" variant="primary" onClick={() => setAdding(true)}>Add facts</Button>
              {onConnectAgents ? <Button size="sm" variant="ghost" onClick={onConnectAgents}>Connect agents</Button> : null}
            </PageHeader>
            <p className="page-intro">What your agents read before they start: instruction files from your machines, Claude Code&rsquo;s own memory, and every note and fact people and agents wrote about a session.</p>
            {catalog.length > 0 ? <MemoryFilters items={catalog} filters={filters} onChange={setFilters} shown={shown.length} /> : null}
          </div>
          {error ? <p role="alert" className="error-note">{error}</p> : null}
          {factsFailed ? (
            <div className="notice notice-error" role="alert">
              <p>Notes and facts could not be loaded.</p>
              <Button size="sm" onClick={() => setGeneration((value) => value + 1)}>Retry</Button>
            </div>
          ) : null}
          {documents === null && !error ? <p className="loading-line" role="status">Loading memory</p> : null}
          {empty ? (
            <EmptyState
              title="Nothing in memory yet"
              body={<>memoar syncs CLAUDE.md, AGENTS.md and the other instruction files from every machine running <code>npx memoar service install</code>. Facts you save from a session show up here too.</>}
              action={<Button size="sm" onClick={() => setAdding(true)}>Add facts from a session</Button>}
            />
          ) : null}
          {catalog.length > 0 ? (
            <div className="session-scroll">
              {shown.length === 0
                ? <EmptyState title="Nothing matches these filters." action={<Button size="sm" onClick={() => setFilters(NO_MEMORY_FILTERS)}>Clear filters</Button>} />
                : <MemoryList items={shown} machineNames={machineNames} selectedKey={selectedKey} onSelect={(item) => setSelection({ type: 'item', key: item.key })} />}
            </div>
          ) : null}
        </div>
      </section>
      <section className="split-detail" aria-label="Memory detail">
        {selection ? (
          <MemoryDetail
            selection={selection}
            catalog={catalog}
            documents={documents ?? []}
            machineNames={machineNames}
            onSelect={setSelection}
            onClose={() => setSelection(null)}
            onOpenSession={onOpenSession}
            onDocumentChanged={replaceDocument}
            onDocumentDeleted={dropDocument}
            onFactChanged={replaceFact}
            onFactDeleted={dropFact}
          />
        ) : (
          <div className="split-placeholder memory-placeholder">
            <p>Select a file, a memory folder or a fact to read it here.</p>
            <ul className="memory-howto">
              <li><strong>Save facts</strong> from any session with Save to memory, or here with Add facts.</li>
              <li><strong>Copy instructions</strong> to another agent from an open file.</li>
              <li><strong>Connect your agents</strong> so they can search sessions and read this memory.</li>
            </ul>
            {onConnectAgents ? <Button size="sm" onClick={onConnectAgents}>Connect agents</Button> : null}
          </div>
        )}
      </section>
      {adding ? (
        <AddFactsModal
          open={adding}
          workspaces={factWorkspaces}
          initialWorkspace={selectedProject}
          onClose={() => setAdding(false)}
          onSaved={(saved) => {
            setFacts((current) => [...saved, ...current]);
            setAdding(false);
            if (saved[0]) setSelection({ type: 'item', key: `fact:${saved[0].id}` });
          }}
        />
      ) : null}
    </div>
  );
}
