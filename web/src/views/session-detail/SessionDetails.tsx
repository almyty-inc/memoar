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
export function SessionDetails({ detail, tags }: { detail: SessionDetailData; tags: string[] }) {
  const { session, provenance } = detail;
  return (
    <details className="session-details">
      <summary>Details</summary>
      <dl>
        <dt>Project folder</dt><dd className="mono">{projectPath(session.workspace)}</dd>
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
