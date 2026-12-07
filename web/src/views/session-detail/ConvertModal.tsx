import { AgentDot } from '../../components/AgentMark';
import { Button, CopyButton, Modal, cn } from '../../components/ui';
import { isWritable, resumeTargets } from '../../lib/resume-targets';
import type { ConversionJob, Machine } from '../../lib/types';

const STATUS: Record<ConversionJob['status'], string> = {
  queued: 'Waiting for the archive.',
  running: 'Writing the session.',
  ready: 'Ready.',
  failed: 'That did not work.',
};

/**
 * Continue a session in another agent. memoar writes the session in that
 * agent's own format on the chosen machine, and says which command opens it.
 * Agents it cannot write yet are listed too, switched off, so the list is
 * never a mystery.
 */
export function ConvertModal({ convertOpen, setConvertOpen, target, setTarget, machines, machineId, setMachineId, conversion, actionError, queueConversion }: {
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
  const upcoming = targets.filter((option) => !option.supported);
  return (
    <Modal open={convertOpen} title="Continue in another agent" description="memoar writes this session in the agent's own format, so you can pick up where it left off. Anything the agent cannot show is listed when it is done." onClose={() => setConvertOpen(false)}>
      <div className="modal-body">
        <label className="field-label">Open on
          {machines.length === 0 ? (
            <span className="field-empty">No machines connected yet</span>
          ) : (
            <select value={machine?.id ?? ''} onChange={(event) => setMachineId(event.target.value)}>
              {machines.map((option) => <option key={option.id} value={option.id}>{option.name}, {option.platform}</option>)}
            </select>
          )}
        </label>
        <p className="meta">memoar can write sessions for these agents. More are coming.</p>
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
        <div className="soon-list" aria-label="Not yet supported">
          <span className="meta">Not yet:</span>
          {upcoming.map((option) => (
            <span key={option.id} className={cn('soon-agent', option.installed && 'soon-installed')} title={option.installed ? 'On this machine. memoar cannot write sessions for it yet.' : 'memoar cannot write sessions for this agent yet.'}>
              <AgentDot source={option.id} />{option.label}
            </span>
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
        <Button variant="primary" onClick={() => void queueConversion()}>Start</Button>
      </footer>
    </Modal>
  );
}
