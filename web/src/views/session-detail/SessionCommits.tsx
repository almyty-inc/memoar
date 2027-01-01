import { useEffect, useState } from 'react';
import { GitCommitHorizontal } from 'lucide-react';
import { Button } from '../../components/ui';
import {
  commitPage, originLabels, repositoryName, shortSha, type CommitArchive, type CommitLink, type CommitLinkMatch,
} from '../../lib/commit-links';

function turns(link: CommitLink): string | null {
  const range = link.turnRange;
  if (!range) return null;
  return range.firstOrdinal === range.lastOrdinal ? `turn ${range.firstOrdinal}` : `turns ${range.firstOrdinal}–${range.lastOrdinal}`;
}

/** The other sessions that produced the same commit, loaded when asked for. */
function CommitSessions({ link, archive, onOpen }: { link: CommitLink; archive: CommitArchive; onOpen: (id: string) => void }) {
  const [others, setOthers] = useState<CommitLinkMatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  if (others === null) {
    return (
      <Button size="sm" onClick={() => {
        setFailed(false);
        archive.forCommit(link.commitSha)
          .then((items) => setOthers(items.filter((item) => item.session.id !== link.sessionId)))
          .catch(() => setFailed(true));
      }}>{failed ? 'Retry' : 'Other sessions'}</Button>
    );
  }
  if (!others.length) return <span className="meta">No other session</span>;
  return (
    <span className="commit-sessions">
      {others.map((item) => (
        <Button key={item.session.id} size="sm" onClick={() => onOpen(item.session.id)}>{item.session.title}</Button>
      ))}
    </span>
  );
}

/**
 * The commits this session produced, with the files and turns behind each.
 * Hidden when there are none, or when the archive does not keep commit links.
 */
export function SessionCommits({ sessionId, archive, onOpen }: {
  sessionId: string;
  archive: CommitArchive;
  onOpen?: ((id: string) => void) | undefined;
}) {
  const [links, setLinks] = useState<CommitLink[]>([]);
  useEffect(() => {
    let live = true;
    archive.forSession(sessionId).then((items) => { if (live) setLinks(items); }).catch(() => { if (live) setLinks([]); });
    return () => { live = false; };
  }, [archive, sessionId]);
  if (!links.length) return null;
  return (
    <details className="session-files session-commits">
      <summary><GitCommitHorizontal size={14} aria-hidden /> Commits ({links.length})</summary>
      {links.map((link) => {
        const page = commitPage(link.repository, link.commitSha);
        const span = turns(link);
        return (
          <div className="file-line" key={link.commitSha}>
            {page ? <a href={page} target="_blank" rel="noreferrer"><code>{shortSha(link.commitSha)}</code></a> : <code>{shortSha(link.commitSha)}</code>}
            <span className="meta">
              {[repositoryName(link.repository), new Date(link.committedAt).toLocaleString(), span,
                `${link.files.length} ${link.files.length === 1 ? 'file' : 'files'}`].filter(Boolean).join(' · ')}
            </span>
            <span className="meta" title={link.files.map((file) => file.path).join('\n')}>{originLabels[link.origin]}</span>
            {link.pullRequests.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer">Pull request</a>)}
            {onOpen ? <CommitSessions link={link} archive={archive} onOpen={onOpen} /> : null}
          </div>
        );
      })}
    </details>
  );
}
