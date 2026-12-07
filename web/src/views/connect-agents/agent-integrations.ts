/**
 * The agents `memoar integrate` can connect, by the ids it takes, in the
 * order of `agent/crates/memoar-cli/src/integrate/catalog.rs`. Names come
 * from `agentLabel`, so they match every other screen.
 */
export const INTEGRATION_AGENTS: ReadonlyArray<{ id: string; note?: string }> = [
  { id: 'claude-code', note: 'Claude Code rewrites its config while it runs. Close open Claude Code sessions first, or restart them afterwards.' },
  { id: 'codex', note: 'Codex asks before each memoar tool call unless you approve the server in ~/.codex/config.toml.' },
  { id: 'cursor' },
  { id: 'gemini' },
  { id: 'opencode' },
  { id: 'copilot-cli' },
  { id: 'vscode' },
  { id: 'windsurf' },
  { id: 'zed' },
  { id: 'goose' },
  { id: 'cline' },
  { id: 'roo' },
  { id: 'kilo' },
  { id: 'devin' },
];

/** What a connected agent can do, and the MCP tools that do it. */
export const AGENT_ABILITIES: ReadonlyArray<{ title: string; body: string; tools: string[] }> = [
  { title: 'Search past sessions', body: 'Find where something was discussed or decided, across every agent and machine.', tools: ['search_sessions', 'list_sessions'] },
  { title: 'Read a session', body: 'Open the turns that matter, or a whole session in pages.', tools: ['get_excerpt', 'get_session'] },
  { title: 'Build an evidence pack', body: 'Pull cited excerpts on a topic into its context, within a token budget.', tools: ['pack', 'get_memory'] },
  { title: 'Read memory', body: 'Read the instruction files from your machines and the facts saved for a project.', tools: ['list_memory_documents', 'get_memory_document', 'export_project_memory'] },
  { title: 'Save to memory', body: 'Write down a decision or convention after real work, cited to its session.', tools: ['save_note'] },
];

export const EXAMPLE_PROMPTS: readonly string[] = [
  'Before you start, check memoar for how we decided to handle database migrations in this repo.',
  'Search my past sessions for the last time the login flow broke and tell me what fixed it.',
  'Read the project memory for this workspace and follow its conventions.',
  'Save the decision we just made about caching to memoar, citing this session.',
];
