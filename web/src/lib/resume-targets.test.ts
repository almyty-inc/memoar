import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WRITABLE_AGENTS, resumeTargets } from './resume-targets';
import type { Machine } from './types';

const ENGINE = join(dirname(fileURLToPath(import.meta.url)), '../../../server/src/convert/engine.ts');

function machine(sources: string[]): Machine {
  return {
    id: 'm', name: 'laptop', platform: 'darwin', status: 'online', lastSeenAt: null, agentVersion: '1',
    sources: sources.map((id) => ({ id, label: id, enabled: true, sessionCount: 1, lastSyncAt: null })),
  };
}

describe('the agents a session can continue in', () => {
  it('are exactly the writers in the server conversion engine', () => {
    const engine = readFileSync(ENGINE, 'utf8');
    const writers = [...engine.matchAll(/\["([a-z0-9-]+)", new \w+Writer\(\)\]/gu)].map((match) => match[1]);
    expect(WRITABLE_AGENTS.map(([id]) => id).sort()).toEqual(writers.sort());
  });

  it('put the agents on the chosen machine first, and list the rest as not yet', () => {
    const targets = resumeTargets(machine(['codex', 'opencode']));
    expect(targets[0]).toMatchObject({ id: 'codex', label: 'Codex CLI', supported: true, installed: true });
    const upcoming = targets.filter((target) => !target.supported);
    expect(upcoming[0]).toMatchObject({ id: 'opencode', installed: true });
    expect(upcoming.map((target) => target.id)).not.toContain('chatgpt-export');
    expect(upcoming.every((target) => target.command === undefined)).toBe(true);
  });
});
