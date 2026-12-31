import { useState } from 'react';
import { Button } from '../../components/ui';
import { candidateNames, codingKinds, codingSources, fileIssue, policyFor, type CodingKind, type FileArchive, type PrivateFile } from '../../lib/coding-files';
import type { SessionDetailData } from '../../lib/types';

function size(bytes: number) {
  return bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB';
}

export function CodingFiles({ detail, userId, archive }: { detail: SessionDetailData; userId: string; archive: FileArchive }) {
  const { id, source, sourceLabel } = detail.session;
  const policy = policyFor(userId, source);
  const [kind, setKind] = useState<CodingKind>(policy.attachment ? 'attachment' : 'output');
  const [files, setFiles] = useState<PrivateFile[] | null>(null);
  const [picked, setPicked] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  if (!codingSources.includes(source)) return null;

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setError('');
    setNote('');
    setBusy(true);
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reach the archive. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const load = () => run(async () => setFiles(await archive.list(id)));
  const suggestions = expanded && policy[kind] ? candidateNames(detail.turns, kind) : [];
  const invalid = picked.some((file) => fileIssue(file, policy.maxMiB));
  async function upload() {
    await run(async () => {
      for (const file of picked) {
        const current = policyFor(userId, source);
        if (!current[kind] || fileIssue(file, current.maxMiB)) throw new Error('Review your file settings before uploading.');
        const added = await archive.upload(id, file, kind);
        setFiles((prev) => [added, ...(prev ?? []).filter((item) => item.id !== added.id)]);
        setPicked((prev) => prev.filter((item) => item !== file));
      }
      setNote('Saved to this session.');
    });
  }

  return (
    <details className="session-files coding-files" onToggle={(event) => {
      setExpanded(event.currentTarget.open);
      if (event.currentTarget.open && files === null && !busy) void load();
    }}>
      <summary>Private files{files?.length ? ' (' + files.length + ')' : ''}<span className="meta">Only you</span></summary>
      {files?.map((file) => (
        <div className="file-line stored-file" key={file.id}>
          <strong>{file.name}</strong>
          <span className="meta">{file.kind === 'output' ? 'Generated' : 'Attachment'} · {size(file.size)}</span>
          <div className="file-actions">
            <Button size="sm" disabled={busy} onClick={() => void run(() => archive.download(id, file))}>Download</Button>
            {confirm === file.id ? <>
              <span>Remove from this session?</span>
              <Button size="sm" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button>
              <Button size="sm" disabled={busy} onClick={() => void run(async () => {
                await archive.remove(id, file);
                setFiles((prev) => prev?.filter((item) => item.id !== file.id) ?? []);
                setConfirm(null);
              })}>Confirm removal</Button>
            </> : <Button size="sm" disabled={busy} onClick={() => setConfirm(file.id)}>Remove…</Button>}
          </div>
        </div>
      ))}
      {!policy.attachment && !policy.output ? (
        <p className="meta">To add files for {sourceLabel}, enable attachments or generated files in Settings → Coding files.</p>
      ) : files !== null ? (
        <fieldset disabled={busy}>
          <legend>Add files to this session</legend>
          <div className="file-line">
            {(['attachment', 'output'] as const).filter((value) => policy[value]).map((value) => (
              <label key={value}><input type="radio" name={'kind-' + id} checked={kind === value} disabled={picked.length > 0} onChange={() => setKind(value)} /> {codingKinds[value]}</label>
            ))}
          </div>
          {suggestions.length ? <p className="meta">Names in loaded messages · {suggestions.slice(0, 8).join(', ')}{suggestions.length > 8 ? '…' : ''}</p> : null}
          <p>Choose the original files. The archive will receive your selected copies as they are now, without masking. Up to {policy.maxMiB} MiB each.</p>
          <input type="file" multiple aria-label="Choose session files" onChange={(event) => {
            const selected = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            setPicked((prev) => [...prev, ...selected]);
            setNote('');
            setError('');
          }} />
          {picked.map((file, index) => (
            <div className="file-line" key={index}>
              <span>{file.name} · {size(file.size)}</span>
              <span className="error-note">{fileIssue(file, policy.maxMiB)}</span>
              <Button size="sm" onClick={() => setPicked((prev) => prev.filter((_, n) => n !== index))}>Deselect</Button>
            </div>
          ))}
          {picked.length ? <Button disabled={busy || invalid || !policy[kind]} onClick={() => void upload()}>Upload selected ({picked.length})</Button> : null}
        </fieldset>
      ) : null}
      <span role="status">{busy ? (picked.length ? 'Uploading…' : 'Loading…') : note}</span>
      {error ? <div role="alert" className="error-note">{error} {files === null ? <Button size="sm" onClick={() => void load()}>Retry</Button> : null}</div> : null}
    </details>
  );
}
