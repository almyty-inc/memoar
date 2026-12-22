import { useState } from 'react';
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
  running: 'Writing the session.',
  ready: 'Ready.',
  failed: 'That did not work.',
};

export function ConvertModal({ onHandoff, busy, convertOpen, setConvertOpen, target, setTarget, machines, machineId, setMachineId, conversion, actionError, queueConversion }: {
  onHandoff: (action: 'copy' | 'download' | 'opencode') => Promise<void>;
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
  queueConversion: () => Promise<void>;
}) {
  const machine = machines.find((candidate) => candidate.id === machineId) ?? machines[0];
  const targets = resumeTargets(machine);
  const writable = targets.filter((option) => option.supported);
  const portable = [
    ...targets.filter((option) => !option.supported),
    { id: 'grok', label: 'Grok' },
    { id: 'mistral', label: 'Mistral' },
  ];
  const [destination, setDestination] = useState('chatgpt-web');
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
          <Button size="sm" disabled={busy} onClick={() => void onHandoff('copy')}>Copy messages</Button>
          <Button size="sm" disabled={busy} onClick={() => void onHandoff('download')}>Download Markdown</Button>
          {destination === 'opencode' ? <Button size="sm" disabled={busy} onClick={() => void onHandoff('opencode')}>Download OpenCode JSON</Button> : null}
          {webChat ? <a href={webChat} target="_blank" rel="noopener noreferrer">Open {label}</a> : null}
        </div>
        <label className="field-label">Open on
          {machines.length === 0 ? (
            <span className="field-empty">No machines connected yet</span>
          ) : (
            <select value={machine?.id ?? ''} onChange={(event) => setMachineId(event.target.value)}>
              {machines.map((option) => <option key={option.id} value={option.id}>{option.name}, {option.platform}</option>)}
            </select>
          )}
        </label>
        <p className="meta">Resume in the agent’s native format</p>
        <div className="choice-list" role="radiogroup" aria-label="Agent">
          {writable.map((option) => (
            <button
              key={option.id}
              type="button"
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
        {conversion ? (
          <div className="conversion-status" role="status">
            <p><strong>{STATUS[conversion.status]}</strong> {conversion.resumeCommand ? 'Run this on the machine:' : conversion.status === 'failed' ? '' : 'This updates when the session is written.'}</p>
            {conversion.resumeCommand ? <div className="command"><code>{conversion.resumeCommand}</code><CopyButton value={conversion.resumeCommand} label="Copy command" /></div> : null}
          </div>
        ) : null}
        {actionError ? <p role="alert" className="error-note">{actionError}</p> : null}
      </div>
      <footer className="modal-actions">
        <Button variant="ghost" onClick={() => setConvertOpen(false)}>Cancel</Button>
        <Button variant="primary" disabled={!machine || busy} onClick={() => void queueConversion()}>Start native conversion</Button>
      </footer>
    </Modal>
  );
}
