import { AgentMark } from '../../components/AgentMark';
import { RedactionBadge, cn, plural } from '../../components/ui';
import { authorLabel } from '../../lib/notes';
import { agentLabel } from '../../lib/source-labels';
import type { MemoryFact } from '../../lib/types';
import { ChangedAt } from './ChangedAt';
import { FACT_KIND_LABELS } from './fact-labels';
import { KIND_LABELS, groupByProject, type MemoryItem } from './memory-catalog';

function title(item: MemoryItem): string {
  if (item.type === 'file') return item.document.title;
  if (item.type === 'folder') return 'Claude Code memory';
  return item.fact.topic ?? item.fact.markdown.split('\n')[0]!.slice(0, 120);
}

/** A summary says so. A note says what kind of fact it is. */
function factTag(fact: MemoryFact): string {
  return fact.noteKind === 'summary' ? 'Summary' : FACT_KIND_LABELS[fact.kind];
}

function detail(item: MemoryItem): string {
  if (item.type === 'file') return item.document.path;
  if (item.type === 'folder') return `${plural(item.documents.length, 'entry', 'entries')}${item.index ? ' and an index' : ''}`;
  return item.fact.sessionTitle ? `From ${item.fact.sessionTitle}` : 'From a session';
}

/**
 * Memory grouped by the project it belongs to, Global first. The project is
 * the heading, so it is the first thing read about every row under it.
 */
export function MemoryList({ items, machineNames, selectedKey, onSelect }: {
  items: MemoryItem[];
  machineNames: Map<string, string>;
  selectedKey: string | null;
  onSelect: (item: MemoryItem) => void;
}) {
  return (
    <div className="memory-list">
      {groupByProject(items).map(({ project, items: rows }) => (
        <section key={project.key} aria-label={project.name}>
          <h2 className="day-header memory-group" title={project.path ?? undefined}>{project.name} <span>{plural(rows.length, 'item')}</span></h2>
          {rows.map((item) => (
            <button
              key={item.key}
              type="button"
              className={cn('session-row memory-row', item.key === selectedKey && 'row-selected')}
              aria-current={item.key === selectedKey ? 'true' : undefined}
              onClick={() => onSelect(item)}
            >
              {item.agents[0] ? <AgentMark source={item.agents[0]} label={agentLabel(item.agents[0])} /> : <AgentMark source="fact" label="Fact" />}
              <span className="session-row-body">
                <span className="session-row-title">{title(item)}</span>
                <span className="session-row-preview mono">{detail(item)}</span>
                <span className="session-row-meta">
                  <span className="tag">{item.type === 'fact' ? factTag(item.fact) : KIND_LABELS[item.kind]}</span>
                  {item.type === 'fact' ? <span className="inline-note-author">{authorLabel(item.fact.author)}</span> : null}
                  {item.agents.length > 0 ? <span>{item.agents.map(agentLabel).join(', ')}</span> : item.type === 'fact' ? null : <span>Every connected agent</span>}
                  {item.type !== 'fact' && machineNames.get(item.machineId) ? <span>{machineNames.get(item.machineId)}</span> : null}
                  {item.type === 'file' ? <ChangedAt document={item.document} /> : <ChangedAt at={item.changedAt} />}
                  {item.type === 'file' && item.document.redactionStatus !== 'clear' ? <RedactionBadge status={item.document.redactionStatus} /> : null}
                </span>
              </span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}
