import { formatDate, redactionSentence } from '../../components/ui';
import type { SessionNote } from '../../lib/notes';
import { projectPath } from '../../lib/projects';
import type { ProvenanceEntry, SessionDetailData } from '../../lib/types';

const HISTORY_LABELS: Record<SessionDetailData['provenance'][number]['kind'], string> = {
  native: 'Captured',
  import: 'Imported',
  conversion: 'Continued from another agent',
  distillation: 'Distilled',
};

/**
 * What the source id of a history entry names. A native capture names the
 * file it was read from. A copy names the transfer or link and the session it
 * was copied from, as `transfer:<id>:<session>`.
 */
function historySource(kind: ProvenanceEntry['kind'], sourceId: string): string {
  if (kind === 'native') return `original file ${sourceId}`;
  const [via, id, session] = sourceId.split(':');
  if (via && id && session) return `${via === 'transfer' ? 'transfer' : via} ${id}, copied from session ${session}`;
  return `source ${sourceId}`;
}

/**
 * Where the session lives, the secret scan, how it reached the archive, and
 * what was derived from it, behind a disclosure. The figures are in the strip
 * above; the transcript is what the page is for.
 */
export function SessionDetails({ detail, tags, machineName, models, notes = [] }: { detail: SessionDetailData; tags: string[]; machineName: string | null; models: readonly string[]; notes?: readonly SessionNote[] }) {
  const { session, provenance } = detail;
  const names = (models.length ? models : session.model ? [session.model] : []).filter((model) => model !== '<synthetic>');
  const cited = notes.filter((note) => note.span).length;
  return (
    <details className="session-details">
      <summary>Details</summary>
      <dl>
        <dt>Project folder</dt><dd className="mono">{projectPath(session.workspace)}</dd>
        {session.branch ? <><dt>Branch</dt><dd className="mono">{session.branch}</dd></> : null}
        {machineName ? <><dt>Machine</dt><dd>{machineName}</dd></> : null}
        {names.length ? <><dt>Models</dt><dd>{names.join(', ')}</dd></> : null}
        <dt>Secret scan</dt><dd>{redactionSentence(session.redactionStatus)}</dd>
        {tags.length ? <><dt>Tags</dt><dd>{tags.map((tag) => `#${tag}`).join(' ')}</dd></> : null}
        <dt>Session id</dt><dd className="mono">{session.id}</dd>
        {provenance.length === 0 ? <><dt>History</dt><dd>None recorded</dd></> : provenance.map((item, index) => (
          // sourceId and parserVersion are optional in the canonical model.
          <div className="provenance-item" key={`${item.kind}-${item.sourceId ?? index}`}>
            <dt>{HISTORY_LABELS[item.kind]}</dt>
            <dd>
              {formatDate(item.capturedAt)}
              {item.parserVersion ? <> with <span className="mono">{item.parserVersion}</span></> : null}
              {item.sourceId ? <><br /><span className="mono meta">{historySource(item.kind, item.sourceId)}</span></> : null}
            </dd>
          </div>
        ))}
        {notes.length ? (
          <><dt>Notes and summaries</dt><dd>{notes.length} on top of this transcript, {cited} citing the turns they came from. The transcript stays the original.</dd></>
        ) : null}
      </dl>
    </details>
  );
}
