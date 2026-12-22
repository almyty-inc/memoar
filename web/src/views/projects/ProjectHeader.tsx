import { displayFolder, isNoProject } from '../../lib/projects';
import { FolderGit2, GitBranch } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Modal } from '../../components/ui';
import type { ProjectPatch } from '../../lib/api/client-projects';
import type { ProjectSummary } from '../../lib/project-index';

/**
 * The project's name, the folders it is made of, and what can be changed
 * about it: its name, which folders belong to it, and whether it is listed.
 * The name memoar detected stays visible under a name the reader chose.
 */
export function ProjectHeader({ project, others, onUpdate }: {
  project: ProjectSummary;
  /** Projects that could be merged into this one. */
  others: ProjectSummary[];
  onUpdate: (patch: ProjectPatch) => Promise<void>;
}) {
  const title = project.shortName ?? project.name;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(title);
  const [merging, setMerging] = useState(false);
  const [mergeKey, setMergeKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (patch: ProjectPatch, done: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await onUpdate(patch);
      done();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The project could not be changed');
    } finally {
      setBusy(false);
    }
  };

  const rename = (event: FormEvent) => {
    event.preventDefault();
    const next = name.trim();
    const displayName = next === '' || next === project.detectedName ? null : next;
    void run({ displayName }, () => setRenaming(false));
  };

  const merge = () => {
    const other = others.find((candidate) => candidate.key === mergeKey);
    if (!other) return;
    void run({ addAliases: [...new Set([other.key, ...other.paths])] }, () => { setMerging(false); setMergeKey(''); });
  };

  return (
    <header className="project-header">
      <div className="project-title">
        <FolderGit2 size={22} aria-hidden="true" />
        {renaming ? (
          <form className="project-rename" onSubmit={rename}>
            <label className="sr-only" htmlFor="project-name">Project name</label>
            <input id="project-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
            <Button size="sm" type="submit" variant="primary" disabled={busy}>Save name</Button>
            <Button size="sm" variant="ghost" onClick={() => { setRenaming(false); setName(title); }}>Cancel</Button>
          </form>
        ) : <h1>{displayFolder(title)}</h1>}
      </div>
      {title !== project.detectedName ? <p className="project-detected">Detected as {project.detectedName}</p> : null}
      <ul className="project-paths" aria-label="Folders">
        {project.paths.filter((path) => !isNoProject(path)).map((path) => <li key={path} className="mono">{displayFolder(path)}</li>)}
      </ul>
      {project.branches.length ? (
        <div className="session-tags" aria-label="Branches">
          {project.branches.slice(0, 8).map((branch) => <span key={branch} className="tag mono-tag"><GitBranch size={12} aria-hidden="true" />{branch}</span>)}
        </div>
      ) : null}
      <div className="project-actions">
        {renaming ? null : <Button size="sm" onClick={() => { setName(title); setRenaming(true); }}>Rename</Button>}
        <Button size="sm" disabled={others.length === 0} onClick={() => setMerging(true)}>Merge with…</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ hidden: !project.hidden }, () => undefined)}>
          {project.hidden ? 'Show project' : 'Hide project'}
        </Button>
      </div>
      {error ? <p role="alert" className="error-note">{error}</p> : null}

      <Modal open={merging} title={`Merge into ${title}`} description="The other project's folders become part of this one. Its sessions are listed here from then on." onClose={() => setMerging(false)}>
        <div className="modal-body">
          <label className="field-label">Project to merge
            <select value={mergeKey} onChange={(event) => setMergeKey(event.target.value)}>
              <option value="">Choose a project</option>
              {others.map((other) => <option key={other.key} value={other.key}>{displayFolder(other.name)} ({other.sessions.toLocaleString('en')} sessions)</option>)}
            </select>
          </label>
          {error ? <p role="alert" className="error-note">{error}</p> : null}
        </div>
        <footer className="modal-actions">
          <Button variant="ghost" onClick={() => setMerging(false)}>Cancel</Button>
          <Button variant="primary" disabled={!mergeKey || busy} onClick={merge}>Merge projects</Button>
        </footer>
      </Modal>
    </header>
  );
}
