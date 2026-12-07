import { useState } from 'react';
import { AgentDot } from '../../components/AgentMark';
import { Button, CopyButton, PageHeader } from '../../components/ui';
import { memoarApi } from '../../lib/api';
import { agentLabel } from '../../lib/source-labels';
import { AGENT_ABILITIES, EXAMPLE_PROMPTS, INTEGRATION_AGENTS } from './agent-integrations';

const HOSTED_ENDPOINT = 'https://api.memoar.dev/v1';

function Command({ value, label }: { value: string; label: string }) {
  return (
    <div className="command install-command">
      <span className="prompt" aria-hidden="true">$</span><code>{value}</code><CopyButton value={value} label={label} />
    </div>
  );
}

/**
 * How an agent gets at sessions and memory: one command per agent, which
 * registers memoar's MCP server and installs its skill in that agent's own
 * config, then what the agent can do with it and what to ask it.
 */
export function ConnectAgentsView({ mcpEndpoint, onMemory, onSettings }: {
  mcpEndpoint: string;
  onMemory: () => void;
  onSettings: () => void;
}) {
  const [agent, setAgent] = useState('claude-code');
  const endpoint = memoarApi.endpoint;
  const login = !endpoint || endpoint === HOSTED_ENDPOINT ? 'npx memoar login' : `npx memoar login --endpoint ${endpoint}`;
  const chosen = INTEGRATION_AGENTS.find((entry) => entry.id === agent) ?? INTEGRATION_AGENTS[0]!;
  const integrate = `npx memoar integrate ${chosen.id}`;

  return (
    <div className="page connect-agents-page">
      <PageHeader title="Connect agents">
        <Button size="sm" variant="ghost" onClick={onMemory}>Open memory</Button>
      </PageHeader>
      <p className="page-intro">Give your coding agents memoar&rsquo;s tools, so they can search your past sessions and read and save memory while they work.</p>

      <section className="settings-section" aria-labelledby="connect-step-1">
        <h2 id="connect-step-1">1. Sign in on the machine the agent runs on</h2>
        <p className="meta">Once per machine. It opens your browser.</p>
        <Command value={login} label="Copy sign-in command" />
      </section>

      <section className="settings-section" aria-labelledby="connect-step-2">
        <h2 id="connect-step-2">2. Connect an agent</h2>
        <div className="chips" role="group" aria-label="Choose an agent">
          {INTEGRATION_AGENTS.map((entry) => (
            <button key={entry.id} type="button" className="chip" aria-pressed={entry.id === chosen.id} onClick={() => setAgent(entry.id)}>
              <AgentDot source={entry.id} />{agentLabel(entry.id)}
            </button>
          ))}
        </div>
        <p>Run this once. It adds memoar to {agentLabel(chosen.id)}&rsquo;s MCP servers and installs the memoar skill. Your existing config is kept, and a backup is made first.</p>
        <Command value={integrate} label={`Copy the command for ${agentLabel(chosen.id)}`} />
        {chosen.note ? <p className="meta">{chosen.note}</p> : null}
        <p className="meta">Every agent found on the machine at once: <code>npx memoar integrate all</code>. See what is connected: <code>npx memoar integrate</code>. Undo: add <code>--uninstall</code>.</p>
      </section>

      <section className="settings-section" aria-labelledby="connect-abilities">
        <h2 id="connect-abilities">What the agent can do then</h2>
        <ul className="connect-abilities">
          {AGENT_ABILITIES.map((ability) => (
            <li key={ability.title}>
              <strong>{ability.title}.</strong> {ability.body}{' '}
              <span className="meta connect-tools">{ability.tools.map((tool) => <code key={tool}>{tool}</code>)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="settings-section" aria-labelledby="connect-prompts">
        <h2 id="connect-prompts">Things to ask it</h2>
        <ul className="connect-prompts">
          {EXAMPLE_PROMPTS.map((prompt) => (
            <li key={prompt}><span>{prompt}</span><CopyButton value={prompt} label="Copy prompt" /></li>
          ))}
        </ul>
      </section>

      <section className="settings-section" aria-labelledby="connect-remote">
        <h2 id="connect-remote">Without installing anything</h2>
        <p>An agent that supports remote MCP servers can reach memoar directly with an API key that has the <code>mcp:use</code> scope.</p>
        <div className="command"><code>{mcpEndpoint}</code><CopyButton value={mcpEndpoint} label="Copy MCP endpoint" /></div>
        <div><Button size="sm" onClick={onSettings}>Create a key in Settings</Button></div>
      </section>
    </div>
  );
}
