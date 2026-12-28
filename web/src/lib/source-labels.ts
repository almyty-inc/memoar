import type { Machine } from './types';

/**
 * What each source is called, mirroring the server's table.
 *
 * Sessions carry their label from the server; this covers the places that only
 * have an id to work with, and a test holds it to the
 * server's table so the two cannot drift.
 */
export const SOURCE_LABELS: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex CLI',
  'antigravity-cli': 'Antigravity CLI',
  'gemini-cli': 'Gemini CLI',
  'grok-cli': 'Grok CLI',
  'mistral-vibe': 'Mistral Vibe',
  'qwen-code': 'Qwen Code',
  'kimi-cli': 'Kimi CLI',
  'qoder': 'Qoder IDE',
  'qoder-cli': 'Qoder CLI',
  'codebuddy': 'CodeBuddy Code',
  'trae': 'TRAE IDE',
  'kimi-code': 'Kimi Code',
  'deepseek-harness': 'DeepSeek Harness',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  copilot: 'GitHub Copilot',
  goose: 'Goose',
  crush: 'Crush',
  roo: 'Roo Code',
  kilo: 'Kilo Code',
  zed: 'Zed',
  'canonical-bundle': 'Canonical bundle',
  'cass-export': 'CASS export',
  'chatgpt-export': 'ChatGPT export',
  'chatgpt-web': 'ChatGPT',
  'claude-web': 'Claude',
  'perplexity-web': 'Perplexity',
  'grok-web': 'Grok',
  'lechat-web': 'Le Chat',
  'deepseek-web': 'DeepSeek',
  'qwen-web': 'Qwen',
  'kimi-web': 'Kimi',
  'zai-web': 'Z.ai',
  'gemini-web': 'Gemini',
  'copilot-web': 'Microsoft Copilot',
  'm365copilot-web': 'Microsoft 365 Copilot',
};

/** The source's own name, or the id when it has none — never a guess. */
export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

/**
 * Agents memoar can connect to that it does not capture sessions from, by the
 * ids `memoar integrate` takes. Kept beside the sources so every screen names
 * an agent the same way.
 */
const INTEGRATION_LABELS: Readonly<Record<string, string>> = {
  gemini: 'Gemini CLI',
  vscode: 'VS Code (GitHub Copilot)',
  'copilot-cli': 'GitHub Copilot CLI',
  windsurf: 'Windsurf',
  devin: 'Devin Desktop',
  cline: 'Cline',
};

/**
 * The one name for an agent, wherever it appears: session rows, memory files
 * and the connect page all go through this.
 */
export function agentLabel(agent: string): string {
  return SOURCE_LABELS[agent] ?? INTEGRATION_LABELS[agent] ?? agent;
}

/**
 * What a machine's connection state is called.
 *
 * The status is an enum on the wire, and the enum was being printed: a machine
 * that had never checked in was labelled `never_connected`, underscore and all,
 * on the machines page and on the overview tile.
 */
const MACHINE_STATUS_LABELS: Readonly<Record<Machine['status'], string>> = {
  online: 'Online',
  offline: 'Offline',
  never_connected: 'Never connected',
};

export function machineStatusLabel(status: Machine['status']): string {
  return MACHINE_STATUS_LABELS[status] ?? String(status).replace(/_/gu, ' ');
}
