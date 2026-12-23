import { useEffect, useRef, useState } from 'react';
import { isNoProject } from '../../lib/projects';
import { AgentDot } from '../../components/AgentMark';
import { Button, CopyButton, Modal } from '../../components/ui';
import { isWritable, resumeTargets } from '../../lib/resume-targets';
import type { ConversionJob, Machine } from '../../lib/types';

const chatUrls = new Map([
  ['chatgpt-web', 'https://chatgpt.com/'],
  ['claude-web', 'https://claude.ai/new'],
  ['grok', 'https://grok.com/'],
  ['mistral', 'https://chat.mistral.ai/'],
]);

const STATUS: Record<ConversionJob['status'], string> = {
  queued: 'Waiting for the archive.',
  running: 'Preparing the session.',
  ready: 'Queuing delivery.',
  failed: 'That did not work.',
};

export function ConvertModal({ source, workspace, deliveredTo, onHandoff, busy, convertOpen, setConvertOpen, target, setTarget, machines, machineId, setMachineId, conversion, actionError, queueConversion }: {
  workspace?: string;
  deliveredTo?: Machine | null;
  source?: string;
  onHandoff: (action: 'copy' | 'review' | 'download' | 'opencode') => Promise<string | void>;
  busy: boolean;
  convertOpen: boolean;
  setConvertOpen: (open: boolean) => void;
  target: ConversionJob['target'];
  setTarget: (target: ConversionJob['target']) => void;
  machines: Machine[];
  machineId: string;
  setMachineId: (machineId: string) => void;
  conversion: ConversionJob | null;
  actionError: string | null;
  queueConversion: (machine: Machine, workspacePath?: string) => Promise<void>;
}) {
  const machine = machineId ? machines.find((candidate) => candidate.id === machineId) : machines[0];
  const sent = deliveredTo && deliveredTo.id === machine?.id && conversion?.target === target ? deliveredTo : null;
  const [folder, setFolder] = useState('');
  const usable = (path: string) => /^(?:\/|[A-Za-z]:[\\/])/u.test(path) && !path.includes('[REDACTED_') && !isNoProject(path);
  const needsFolder = workspace !== undefined && !usable(workspace);
  const invalidFolder = folder.trim() ? !usable(folder.trim()) : needsFolder;
  const targets = resumeTargets(machine);
  const writable = targets.filter((option) => option.supported);
  const portable = [
    ...targets.filter((option) => !option.supported),
    { id: 'grok', label: 'Grok' },
    { id: 'mistral', label: 'Mistral' },
  ];
  const [destination, setDestination] = useState(source === 'chatgpt-web' ? 'claude-web' : 'chatgpt-web');
  const [preview, setPreview] = useState('');
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const prepare = async (mode: 'copy' | 'review') => {
    setManual(false);
    setCopied(false);
    const text = preview || await onHandoff(mode);
    if (!text || !active.current) return;
    if (mode === 'review') {
      setPreview(text);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setPreview(text);
      setManual(true);
    }
  };
  const label = portable.find((item) => item.id === destination)?.label;
  const webChat = chatUrls.get(destination);
  return (
    <Modal open={convertOpen} title="Continue in another agent" description="Resume a session on your computer or bring its messages into a new chat." onClose={() => setConvertOpen(false)}>
      <div className="modal-body">
        <label className="field-label">New chat in
          <select value={destination} onChange={(event) => setDestination(event.target.value)}>
            {portable.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        {destination === 'opencode' ? <p className="meta">In the destination project, run <code>opencode session import ~/Downloads/memoar-opencode.json</code> with OpenCode 2. Use the downloaded filename if your browser renamed it. Only visible messages are included.</p> : <p className="meta">Review the messages, then {webChat ? 'paste them or attach the Markdown file in' : 'paste them into a new conversation in'} {label}. Files, tool output and private reasoning are excluded. Nothing is sent automatically.</p>}
        <div className="modal-actions">
          <Button size="sm" disabled={busy} onClick={() => void prepare('review')}>Review messages</Button>
          <Button size="sm" disabled={busy} onClick={() => void prepare('copy')}>Copy messages</Button>
          <Button size="sm" disabled={busy} onClick={() => void onHandoff('download')}>Download Markdown</Button>
          {destination === 'opencode' ? <Button size="sm" disabled={busy} onClick={() => void onHandoff('opencode')}>Download OpenCode JSON</Button> : null}
          {webChat ? <a href={webChat} target="_blank" rel="noopener noreferrer">Open {label}</a> : null}
        </div>
        {copied ? <p role="status">Messages copied. {webChat ? `Open ${label} and paste them into a new chat.` : 'Paste them into a new conversation.'}</p> : null}
        {preview ? (
          <label className="field-label">Messages to transfer
            {manual ? <span role="status">Clipboard access was blocked. Select the text below and copy it manually.</span> : null}
            <textarea rows={7} readOnly value={preview} onFocus={(event) => event.currentTarget.select()} />
          </label>
        ) : null}
        <label className="field-label">Open on
          {machines.length === 0 ? (
            <span className="field-empty">No machines connected yet</span>
          ) : (
            <select disabled={busy} value={machine?.id ?? ''} onChange={(event) => { setMachineId(event.target.value); setFolder(''); }}>
              {!machine ? <option value="" disabled>Choose a computer</option> : null}
              {machines.map((option) => <option key={option.id} value={option.id}>{option.name}, {option.platform}</option>)}
            </select>
          )}
        </label>
        {machine ? (
          <>
            <label className="field-label">Project folder on {machine.name}
              <input value={folder} disabled={busy} maxLength={4096} aria-invalid={invalidFolder} onChange={(event) => setFolder(event.target.value)} placeholder={needsFolder ? 'Enter the absolute folder path' : workspace} />
            </label>
            <p className="meta">{invalidFolder ? 'Enter an absolute path on this computer. ' : ''}Memoar sends the folder path to the archive to place the session. Enable Continue here in the desktop app or run <code>memoar listen</code> on {machine.name}.</p>
          </>
        ) : null}
        <p className="meta">Resume in the agent’s native format</p>
        <div className="choice-list" role="radiogroup" aria-label="Agent">
          {writable.map((option) => (
            <button
              key={option.id}
              type="button"
              disabled={busy}
              role="radio"
              aria-checked={target === option.id}
              className="choice"
              onClick={() => { if (isWritable(option.id)) setTarget(option.id); }}
            >
              <span className="radio-dot" aria-hidden="true" />
              <AgentDot source={option.id} />
              <strong>{option.label}</strong>
              {option.installed ? <span className="choice-note">on this machine</span> : null}
              <small className="mono">{option.command}</small>
            </button>
          ))}
        </div>
        {conversion && conversion.target === target && (busy || sent) ? (
          <div className="conversion-status" role="status">
            <p>{sent ? `Queued for ${sent.name}. Run the command after Memoar receives the session there.` : STATUS[conversion.status]}</p>
            {sent && conversion.resumeCommand ? <div className="command"><code>{conversion.resumeCommand}</code><CopyButton value={conversion.resumeCommand} label="Copy command" /></div> : null}
          </div>
        ) : null}
        {actionError ? <p role="alert" className="error-note">{actionError}</p> : null}
      </div>
      <footer className="modal-actions">
        <Button variant="ghost" onClick={() => setConvertOpen(false)}>Close</Button>
        <Button variant="primary" disabled={!machine || busy || invalidFolder || !!sent} onClick={() => machine && void queueConversion(machine, folder.trim() || undefined)}>{sent ? 'Delivery queued' : 'Start native conversion'}</Button>
      </footer>
    </Modal>
  );
}
