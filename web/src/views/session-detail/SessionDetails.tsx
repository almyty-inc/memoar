import { formatDate, redactionSentence } from '../../components/ui';
import { projectPath } from '../../lib/projects';
import type { SessionDetailData } from '../../lib/types';

const HISTORY_LABELS: Record<SessionDetailData['provenance'][number]['kind'], string> = {
  native: 'Captured',
  import: 'Imported',
  conversion: 'Continued from another agent',
  distillation: 'Distilled',
};

/**
 * Where the session lives, the secret scan, and how it reached the archive,
 * behind a disclosure. The figures are in the strip above; the transcript is
 * what the page is for.
 */
export function SessionDetails({ detail, tags, machineName, models }: { detail: SessionDetailData; tags: string[]; machineName: string | null; models: readonly string[] }) {
  const { session, provenance } = detail;
  const names = (models.length ? models : session.model ? [session.model] : []).filter((model) => model !== '<synthetic>');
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
              {item.sourceId ? <><br /><span className="mono meta">original file {item.sourceId}</span></> : null}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
