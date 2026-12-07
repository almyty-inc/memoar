import { useState } from 'react';
import { Button, CopyButton } from '../components/ui';
import { memoarApi } from '../lib/api';
import { agentLabel } from '../lib/source-labels';
import { MEMORY_DIALECTS, type MemoryConversionBundle, type MemoryDialect, type MemoryDocument } from '../lib/types';

/**
 * Copy to another agent: the same instructions, at the file the other agent
 * reads.
 *
 * The text is copied as it is. Nothing is rewritten, no frontmatter is
 * invented and no model is involved. The panel shows what would be written
 * and where, and the command that writes it on a machine, because writing to
 * somebody's disk belongs on that machine.
 *
 * Every agent is offered rather than only the ones with a file in this scope.
 * Which agents have a user-wide file and which only a project one is the
 * server's table, and the refusal it sends back says exactly what is missing.
 */
export function MemoryConvertPanel({ document }: { document: MemoryDocument }) {
  const [source, setSource] = useState(document.readers[0] ?? 'claude-code');
  const [target, setTarget] = useState<MemoryDialect>('codex');
  const [bundle, setBundle] = useState<MemoryConversionBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const preview = async () => {
    setBusy(true);
    setError(null);
    setBundle(null);
    try {
      setBundle(await memoarApi.convertMemory({
        source,
        target,
        scope: document.scope,
        ...(document.workspacePath ? { workspacePath: document.workspacePath } : {}),
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The copy could not be prepared');
    } finally {
      setBusy(false);
    }
  };

  const command = bundle ? `memoar memory convert --source ${bundle.source} --target ${bundle.target} --scope ${bundle.scope} --here` : '';

  return (
    <div className="memory-convert">
      <h3>Copy to another agent</h3>
      <p className="meta">
        The same text, saved where {agentLabel(target)} looks for it. Nothing is rewritten. Run the command
        shown on the machine where the file should go.
      </p>
      <div className="memory-convert-controls">
        <label>
          Read by
          <select value={source} onChange={(event) => setSource(event.target.value)} aria-label="Copy from agent">
            {document.readers.map((reader) => <option key={reader} value={reader}>{agentLabel(reader)}</option>)}
          </select>
        </label>
        <label>
          Copy to
          <select value={target} onChange={(event) => setTarget(event.target.value as MemoryDialect)} aria-label="Copy to agent">
            {MEMORY_DIALECTS.filter((dialect) => dialect !== source)
              .map((dialect) => <option key={dialect} value={dialect}>{agentLabel(dialect)}</option>)}
          </select>
        </label>
        <Button size="sm" onClick={() => void preview()} disabled={busy}>
          {busy ? 'Preparing' : `Copy to ${agentLabel(target)}`}
        </Button>
      </div>

      {error ? <p role="alert" className="error-note">{error}</p> : null}

      {bundle ? (
        <div className="memory-convert-result">
          <p>
            {bundle.report.documents} {bundle.report.documents === 1 ? 'file' : 'files'}
            {bundle.report.concatenated ? ', joined into one with a note saying where each part came from' : ''}
          </p>
          <ul>
            {bundle.files.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>
                <span>{file.size} bytes</span>
                <span className="memory-convert-sources">{file.sources.join(', ')}</span>
              </li>
            ))}
          </ul>
          <div className="command"><code>{command}</code><CopyButton value={command} label="Copy command" /></div>
        </div>
      ) : null}
    </div>
  );
}
