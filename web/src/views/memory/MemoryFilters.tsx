import { AgentDot } from '../../components/AgentMark';
import { Button, plural } from '../../components/ui';
import { agentLabel } from '../../lib/source-labels';
import { authorLabel } from '../../lib/notes';
import { KIND_LABELS, applyFilters, authorKey, countBy, isMemoryFiltered, NO_MEMORY_FILTERS, type MemoryFilters as Filters, type MemoryItem, type MemoryKind } from './memory-catalog';

const RANGES: Array<[string, string]> = [
  ['all', 'Changed any time'],
  ['1', 'Changed today'],
  ['7', 'Changed in 7 days'],
  ['30', 'Changed in 30 days'],
];

/**
 * The same controls the session list has, at the top: agents as chips, then
 * project, type and when it changed. Each option says how many rows it would
 * show given the other filters.
 */
export function MemoryFilters({ items, filters, onChange, shown }: {
  items: MemoryItem[];
  filters: Filters;
  onChange: (filters: Filters) => void;
  shown: number;
}) {
  const agents = [...countBy(applyFilters(items, filters, 'agent'), (item) => item.agents)].sort(([left], [right]) => agentLabel(left).localeCompare(agentLabel(right)));
  const projectRows = applyFilters(items, filters, 'project');
  const projectCounts = countBy(projectRows, (item) => [item.project.key]);
  const projects = [...new Map(items.map((item) => [item.project.key, item.project])).values()].sort((left, right) => left.name.localeCompare(right.name));
  const kinds = countBy(applyFilters(items, filters, 'kind'), (item) => [item.kind]);
  const authorCounts = countBy(applyFilters(items, filters, 'author'), (item) => (item.type === 'fact' ? [authorKey(item.fact)] : []));
  const authors = [...new Map(items.flatMap((item) => (item.type === 'fact' ? [[authorKey(item.fact), authorLabel(item.fact.author)] as const] : []))).entries()]
    .sort(([, left], [, right]) => left.localeCompare(right));

  const chooseRange = (value: string) => {
    const days = Number(value);
    onChange({ ...filters, within: value, cutoff: value === 'all' || !Number.isFinite(days) ? null : Date.now() - days * 24 * 60 * 60 * 1000 });
  };

  return (
    <section className="list-toolbar" aria-label="Memory filters">
      <div className="chips" role="group" aria-label="Filter by agent">
        <button type="button" className="chip" aria-pressed={filters.agent === 'all'} onClick={() => onChange({ ...filters, agent: 'all' })}>All agents</button>
        {agents.map(([agent, count]) => (
          <button key={agent} type="button" className="chip" aria-pressed={filters.agent === agent} onClick={() => onChange({ ...filters, agent: filters.agent === agent ? 'all' : agent })}>
            <AgentDot source={agent} />{agentLabel(agent)} <span className="meta">{count}</span>
          </button>
        ))}
      </div>
      <label>
        <span className="sr-only">Filter by project</span>
        <select className="select-plain" value={filters.project} onChange={(event) => onChange({ ...filters, project: event.target.value })}>
          <option value="all">All projects</option>
          {projects.map((project) => <option key={project.key} value={project.key} title={project.path ?? undefined}>{project.name} ({projectCounts.get(project.key) ?? 0})</option>)}
        </select>
      </label>
      <label>
        <span className="sr-only">Filter by type</span>
        <select className="select-plain" value={filters.kind} onChange={(event) => onChange({ ...filters, kind: event.target.value })}>
          <option value="all">All types</option>
          {(Object.keys(KIND_LABELS) as MemoryKind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]} ({kinds.get(kind) ?? 0})</option>)}
        </select>
      </label>
      {authors.length > 0 ? (
        <label>
          <span className="sr-only">Filter by author</span>
          <select className="select-plain" value={filters.author} onChange={(event) => onChange({ ...filters, author: event.target.value })}>
            <option value="all">All authors</option>
            {authors.map(([key, label]) => <option key={key} value={key}>{label} ({authorCounts.get(key) ?? 0})</option>)}
          </select>
        </label>
      ) : null}
      <label>
        <span className="sr-only">Filter by when it changed</span>
        <select className="select-plain" value={filters.within} onChange={(event) => chooseRange(event.target.value)}>
          {RANGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <input className="filter-input" value={filters.query} onChange={(event) => onChange({ ...filters, query: event.target.value })} placeholder="Search memory" aria-label="Search memory" />
      {isMemoryFiltered(filters) ? (
        <>
          <span className="meta">{plural(shown, 'match', 'matches')}</span>
          <Button size="sm" variant="ghost" onClick={() => onChange(NO_MEMORY_FILTERS)}>Clear</Button>
        </>
      ) : null}
    </section>
  );
}
