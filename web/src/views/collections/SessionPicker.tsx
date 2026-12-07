import { useMemo, useState } from 'react';
import { AgentMark } from '../../components/AgentMark';
import { Button, formatDate, plural } from '../../components/ui';
import type { Machine } from '../../lib/types';
import { projectName, projectPath as workspaceLabel } from '../../lib/projects';
import { NO_FILTERS, TimelineFilters, sourceOptions, workspaceOptions, type Filters } from '../timeline/TimelineFilters';
import { queryFor } from '../timeline/use-filtered-sessions';
import { useSessionFacets } from '../timeline/use-session-facets';
import { usePickerResults } from './use-picker-results';

/**
 * Finding sessions to add: text searches transcripts, the filters narrow by
 * project, agent and time, and each result has a checkbox. Sessions already in
 * the collection show ticked and cannot be added twice.
 */
export function SessionPicker({ memberIds, machines, onAdd, onCancel }: {
  memberIds: ReadonlySet<string>;
  machines: Machine[];
  onAdd: (sessionIds: string[]) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const facets = useSessionFacets();
  // A project is sent as the folders it is made of. The archive's facets list
  // every folder, so the paths do not wait on the results.
  const projectPaths = useMemo(() => workspaceOptions([], filters.workspace, facets).paths, [filters.workspace, facets]);
  const query = useMemo(() => queryFor(filters, projectPaths), [filters, projectPaths]);
  const results = usePickerResults(text, query);
  const sources = useMemo(() => sourceOptions(machines, results.sessions, filters.source, facets), [machines, results.sessions, filters.source, facets]);
  const workspaces = useMemo(() => workspaceOptions(results.sessions, filters.workspace, facets).options, [results.sessions, filters.workspace, facets]);

  const flip = (id: string) => setChosen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const add = async () => {
    setAdding(true);
    setError(null);
    try {
      await onAdd([...chosen]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The sessions could not be added');
      setAdding(false);
    }
  };

  return (
    <section className="session-picker" aria-label="Add sessions">
      <div className="picker-search">
        <input type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder="Search transcripts" aria-label="Search sessions to add" autoFocus />
      </div>
      <TimelineFilters sources={sources} workspaces={workspaces} filters={filters} onChange={setFilters} shown={null} />

      <div className="picker-results" aria-busy={results.loading}>
        {results.sessions.map((session) => {
          const member = memberIds.has(session.id);
          return (
            <label key={session.id} className="picker-row">
              <input type="checkbox" checked={member || chosen.has(session.id)} disabled={member} onChange={() => flip(session.id)} />
              <AgentMark source={session.source} label={session.sourceLabel} size={22} />
              <span className="picker-row-body">
                <span className="picker-row-title">{session.title}</span>
                <span className="session-row-meta">
                  <span>{session.sourceLabel}</span>
                  <span title={workspaceLabel(session.workspace)}>{projectName(session.workspace)}</span>
                  <span>{plural(session.turnCount, 'turn')}</span>
                  <span>{formatDate(session.updatedAt)}</span>
                  {member ? <span>In collection</span> : null}
                </span>
              </span>
            </label>
          );
        })}
        {results.loading ? <p className="meta picker-note">Loading sessions</p> : null}
        {!results.loading && results.sessions.length === 0 ? <p className="meta picker-note">{results.error ?? 'No sessions match.'}</p> : null}
        {results.hasMore && !results.loading ? <Button size="sm" variant="ghost" onClick={results.loadMore}>Load more sessions</Button> : null}
      </div>

      <footer className="picker-actions">
        {error ? <p role="alert" className="error-note">{error}</p> : null}
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={chosen.size === 0 || adding} onClick={() => void add()}>
          {adding ? 'Adding' : chosen.size === 0 ? 'Add sessions' : `Add ${plural(chosen.size, 'session')}`}
        </Button>
      </footer>
    </section>
  );
}
