import { useState } from 'react';
import { Toggle } from '../../components/ui';
import { codingSources, limits, policyFor, savePolicy, type FilePolicy } from '../../lib/coding-files';
import { sourceLabel } from '../../lib/source-labels';

export function CodingFilesTab({ userId }: { userId: string }) {
  const [agent, setAgent] = useState('claude-code');
  const [policy, setPolicy] = useState(() => policyFor(userId, agent));
  const [message, setMessage] = useState('');
  function update(patch: Partial<FilePolicy>) {
    const next = { ...policy, ...patch };
    if (!savePolicy(userId, agent, next)) {
      setMessage('Could not save settings. Check browser storage permissions.');
      return;
    }
    setPolicy(next);
    setMessage('Saved for ' + sourceLabel(agent) + ' in this browser.');
  }
  return (
    <section className="settings-section">
      <header><div>
        <h2>Coding session files</h2>
        <p>Choose which files you can add to a session in this browser. Each upload needs your selection. Turning an option off keeps existing files.</p>
      </div></header>
      <label className="coding-choice">Coding agent
        <select value={agent} onChange={(event) => {
          const id = event.currentTarget.value;
          setAgent(id);
          setPolicy(policyFor(userId, id));
          setMessage('');
        }}>
          {codingSources.map((id) => <option key={id} value={id}>{sourceLabel(id)}</option>)}
        </select>
      </label>
      <div className="toggle-list">
        <Toggle label="Attachments" hint="Files you supplied to the agent" checked={policy.attachment} onChange={(attachment) => update({ attachment })} />
        <Toggle label="Generated files" hint="Reports, images, code and other outputs the agent created" checked={policy.output} onChange={(output) => update({ output })} />
      </div>
      <label className="coding-choice">Maximum size per file
        <select value={policy.maxMiB} onChange={(event) => update({ maxMiB: Number(event.currentTarget.value) })}>
          {limits.map((limit) => <option key={limit} value={limit}>{limit} MiB</option>)}
        </select>
      </label>
      <p className="meta" role="status">{message}</p>
    </section>
  );
}
