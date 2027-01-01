export type ViewId =
  | 'timeline'
  | 'search'
  | 'collections'
  | 'import'
  | 'sharing'
  | 'machines'
  | 'memory'
  /** How to give each coding agent memoar's tools: `memoar integrate`. */
  | 'agents'
  | 'teams'
  | 'settings'
  | 'onboarding'
  | 'signin'
  /** Approving a `memoar login` started in a terminal. */
  | 'device'
  /** Approving an MCP connector, such as claude.ai, that asked for access over OAuth. */
  | 'oauth-consent'
  | 'session'
  | 'projects'
  /** One project's page, /projects/:name. */
  | 'project'
  /** An address with no screen behind it. It has no path of its own: it is
      whatever the reader typed, and the address bar keeps saying so. */
  | 'not-found';


/** A user-authored mark on a session: a pin, a tag, a note, a collection link. */
export interface Annotation {
  id: string;
  sessionId: string;
  turnId?: string;
  blockId?: string;
  kind: 'tag' | 'collection' | 'pin' | 'note' | 'summary' | 'redaction_mask';
  value: Record<string, unknown>;
  /** Filled by the server from the credential. Absent on annotations from before authors were recorded. */
  author?: AnnotationAuthor;
  createdAt: string;
  updatedAt: string;
}

/** Who wrote an annotation: a person, an API key, or an agent over MCP. */
export interface AnnotationAuthor {
  kind: 'user' | 'api_key' | 'agent';
  id: string;
  name: string;
}

/** A search row a note or summary matched, rather than the transcript. */
export interface NoteHit {
  annotationId: string;
  kind: 'note' | 'summary';
  excerpt: string;
  /** The turns the matched note cites, inclusive. */
  turnStart?: number;
  turnEnd?: number;
}

/** The signed-in account, as reported by the server. Never assembled locally. */
export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  /** Whether there is a password to change. False for a provider-only account. The server decides. */
  hasPassword: boolean;
}

export type RedactionStatus = 'clear' | 'findings' | 'reviewed';
export type SourceId = string;

export interface SessionSummary {
  id: string;
  title: string;
  summary: string;
  source: SourceId;
  sourceLabel: string;
  workspace: string;
  /* Optional because a session may genuinely have no branch, no model and no
     measurable duration. A stand-in for any of them reads as a fact. */
  branch?: string;
  machineId?: string;
  model?: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  tokenCount: number;
  durationMinutes?: number;
  redactionStatus: RedactionStatus;
  pinned?: boolean;
  score?: number;
  highlight?: string;
  /** The session that ran this one as a sub-agent. */
  parentSessionId?: string;
  /** The earlier part of the conversation, before its context ran out. */
  continuesSessionId?: string;
  /** The later part that continues this one. */
  continuedBySessionId?: string;
  subagentCount?: number;
  compactionCount?: number;
  /** Notes and summaries on the session. Absent where the server did not count them. */
  noteCount?: number;
  /** Set on a search row when a note matched. */
  noteHit?: NoteHit;
}

/** The parts of a conversation, oldest first, and the sub-agents a session ran. */
export interface RelatedSessions {
  chain: SessionSummary[];
  subagents: SessionSummary[];
}

export interface TimelineGroup {
  date: string;
  sessions: SessionSummary[];
}

export type ContentBlock =
  | { id: string; kind: 'text' | 'thinking' | 'system' | 'error'; text: string }
  | { id: string; kind: 'tool_call'; name: string; callId: string; data: Record<string, unknown> }
  | { id: string; kind: 'tool_result'; callId: string; text: string; status: 'success' | 'error' }
  | { id: string; kind: 'diff'; path: string; oldText: string; newText: string }
  | {
    id: string; kind: 'artifact'; name: string; mediaType: string; text?: string; referenceOnly?: boolean; bytes?: number; originalChat?: string;
    /** Attachment blocks only: whether the server holds the file itself. Absent when it did not say. */
    archived?: boolean;
    /** The API path that redirects to the archived file. Set only when `archived` is true. */
    download?: string;
  };

export interface SessionTurn {
  id: string;
  ordinal: number;
  parentId: string | null;
  role: 'user' | 'assistant' | 'system' | 'tool';
  createdAt: string;
  model?: string;
  tokens?: { input: number; output: number };
  blocks: ContentBlock[];
}

/** Mirrors ProvenanceEntry in the canonical model. */
export interface ProvenanceEntry {
  kind: 'native' | 'import' | 'conversion' | 'distillation';
  sourceId?: string;
  capturedAt: string;
  parserVersion?: string;
}

export interface SessionDetailData {
  session: SessionSummary;
  turns: SessionTurn[];
  provenance: ProvenanceEntry[];
  tokenTotals: { input: number; output: number; cacheRead: number };
  /** Where the turns not loaded yet start. Null once the whole session is here. */
  nextCursor: string | null;
}

/** The figures a session header shows, for the whole session when `complete`. */
export interface SessionStats {
  turns: number;
  /** Turns where the person typed something, not counting compaction notes. */
  userPrompts: number;
  toolCalls: number;
  /** Times the agent compacted its context. */
  compactions: number;
  /** Distinct files an edit, write or patch named. */
  filesTouched: number;
  firstTurnAt: string | null;
  lastTurnAt: string | null;
  /** First turn to last, on the wall clock. */
  spanMinutes: number;
  /** The gaps between turns that were work, leaving out long pauses. */
  activeMinutes: number;
  tokens: { input: number; output: number; cacheRead: number };
  models: string[];
  /** Turns per slice of the span, oldest first. */
  activity: number[];
  /** False when the figures cover only the turns loaded so far. */
  complete: boolean;
}

export interface SearchAggregation {
  label: string;
  value: string;
  count: number;
}

export interface SearchResponse {
  items: SessionSummary[];
  nextCursor: string | null;
  /**
   * What the archive actually aggregates. `dates` was declared here and read
   * by the filter panel, but no server has ever sent it; the wire type is an
   * open record, so the two sides were never compared and the panel showed an
   * empty Date facet for every query.
   */
  aggregations: {
    agents: SearchAggregation[];
    workspaces: SearchAggregation[];
  };
  meta: {
    requestedMode: 'hybrid' | 'lexical' | 'semantic';
    realizedMode: 'hybrid' | 'lexical' | 'semantic';
    tookMs: number;
    semanticFailure: string | null;
  };
}

export interface Collection {
  id: string;
  name: string;
  description: string;
  sessionCount: number;
  updatedAt: string;
  color: string;
}

export interface ShareGrant {
  id: string;
  sessionId: string;
  sessionTitle: string;
  permission: 'viewer' | 'importer';
  status: 'active' | 'revoked' | 'expired';
  token?: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface Transfer {
  id: string;
  sessionId: string;
  sessionTitle: string;
  senderEmail: string;
  recipientEmail: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired';
  direction: 'incoming' | 'outgoing';
  createdAt: string;
}

/**
 * A team the signed-in account is an active member of.
 *
 * `memberCount` is the server's count of active members — accepted ones only,
 * so it does not move when somebody is invited. Who those members are is a
 * separate read (`listTeamMembers`) and is never inferred from this number.
 */
export interface Team {
  id: string;
  orgId: string;
  name: string;
  memberCount: number;
}

/**
 * One row of a team's roster. `invited` has been asked and agreed to nothing;
 * `active` has joined. The two are never rendered as one thing.
 */
export interface TeamMember {
  userId: string;
  email: string;
  status: 'invited' | 'active';
}

/**
 * A team this account has been asked to join and has not joined.
 *
 * Deliberately a different type from Team, because being invited is not being
 * a member: the invitation decides nothing about who can see this account's
 * work until it is accepted.
 */
export interface TeamInvitation {
  teamId: string;
  teamName: string;
  orgId: string;
}

/**
 * Artifacts collected from one tool that the archive could not turn into a
 * session. A source reporting these and no sessions is reading the wrong files.
 */
export interface UnparsedSource {
  source: string;
  artifacts: number;
  diagnostic: string | null;
}

export interface MachineSource {
  id: SourceId;
  /** Whether the agent on that machine is configured to read this store. */
  enabled: boolean;
  label: string;
  /**
   * How capture is going for this source, when the archive reports one.
   *
   * Optional because today nothing does. It used to be derived from `enabled`,
   * so every source anybody had switched on read "Synced" for ever — a column
   * of a status nobody had measured, beside a last-sync time of "Never".
   */
  state?: 'synced' | 'syncing' | 'attention' | 'disabled';
  sessionCount: number;
  lastSyncAt: string | null;
  /** Whether the agent found this store on the machine, when it says. */
  detected?: boolean;
}

export interface Machine {
  id: string;
  name: string;
  platform: string;
  status: 'online' | 'offline' | 'never_connected';
  lastSeenAt: string | null;
  agentVersion: string;
  sources: MachineSource[];
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ApiKeyCreateResult {
  apiKey: ApiKey;
  secret: string;
}

export interface PackEvidence {
  sessionId: string;
  turnStart: number;
  turnEnd: number;
  ageDays: number;
  /** The archived turns themselves, never a summary of them. */
  excerpt: string;
  /** Set when a note or summary matched and the excerpt quotes the turns it cites. */
  noteId?: string;
  noteKind?: 'note' | 'summary';
}

export interface PackResponse {
  query: string;
  markdown: string;
  evidence: PackEvidence[];
  tokenEstimate: number;
  staleCount: number;
  redactionStatus: 'clear' | 'findings' | 'mixed';
}

export interface ConversionJob {
  id: string;
  sessionId: string;
  target: 'claude-code' | 'codex' | 'antigravity-cli';
  status: 'queued' | 'running' | 'ready' | 'failed';
  createdAt: string;
  resumeCommand?: string;
  report: Record<string, unknown>;
}

export interface DashboardData {
  timeline: TimelineGroup[];
  /** Sessions in the archive, as counted by the server. */
  archivedSessions: number;
  collections: Collection[];
  grants: ShareGrant[];
  transfers: Transfer[];
  machines: Machine[];
  apiKeys: ApiKey[];
}

export interface DashboardState extends DashboardData {
  nextTimelineCursor?: string | null;
}

/** An instruction file an agent reads: CLAUDE.md, AGENTS.md, .goosehints. */
export interface MemoryDocument {
  id: string;
  scope: 'global' | 'project';
  machineId: string;
  workspacePath?: string;
  path: string;
  title: string;
  /** The supported tools that read this path. */
  readers: string[];
  contentHash: string;
  /** When the file was last synced. Moves on every sync. */
  capturedAt: string;
  /** When the file's content last changed. Absent on archives older than contract 0.5.2. */
  changedAt?: string;
  /**
   * What the secret scanner made of this file, and whether anyone has looked.
   * The same three words a session's status uses, because it is the same
   * question. While this is 'findings' the text does not leave the archive.
   */
  redactionStatus: RedactionStatus;
  /** The kind of each match — api_key, email, path — never the matched text. */
  redactionFindings: string[];
}

/**
 * The dialects a conversion can be written into.
 *
 * Cursor is missing on purpose: it reads nothing from a `.cursor/rules/*.mdc`
 * without frontmatter, and inventing frontmatter would not be the mechanical
 * port this is. Held to the server's list by a test, because a target the page
 * offers and the archive refuses is a button that does nothing.
 */
export const MEMORY_DIALECTS = [
  'antigravity-cli',
  'claude-code',
  'codex',
  'copilot',
  'crush',
  'goose',
  'kilo',
  'opencode',
  'roo',
  'zed',
] as const;

export type MemoryDialect = (typeof MEMORY_DIALECTS)[number];

/**
 * What the archive says it would write, and where.
 *
 * Which tools have no file in a given scope is the server's table, not this
 * one: the page offers every dialect and renders the refusal when a pairing has
 * nowhere to land. A fourth copy of that table is a fourth thing to drift.
 */
export interface MemoryConversionBundle {
  source: string;
  target: MemoryDialect;
  scope: 'global' | 'project';
  workspacePath?: string;
  files: { path: string; size: number; sources: string[] }[];
  report: { documents: number; concatenated: boolean };
}

export interface MemoryRevision {
  id: string;
  documentId: string;
  contentHash: string;
  text: string;
  size: number;
  capturedAt: string;
  /** The file's modification time when this content was first captured. */
  modifiedAt?: string;
}

export const MEMORY_FACT_KINDS = ['fact', 'decision', 'convention', 'solution', 'environment'] as const;
export type MemoryFactKind = (typeof MEMORY_FACT_KINDS)[number];

/** A fact saved from a session, cited to it. */
export interface MemoryFact {
  id: string;
  sessionId: string;
  sessionTitle: string | null;
  workspace: string | null;
  topic: string | null;
  kind: MemoryFactKind;
  markdown: string;
  turnStart: number | null;
  turnEnd: number | null;
  /** Who wrote it down. `agent` means an agent called save_note. */
  origin: 'distillation' | 'manual' | 'agent';
  /** Every note and summary is listed. Optional for servers that predate it, which sent notes only. */
  noteKind?: 'note' | 'summary';
  turnId?: string;
  blockId?: string;
  /** The agent of the cited session. */
  source?: string | null;
  /** Null when nobody recorded who wrote it. */
  author?: AnnotationAuthor | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryFactInput {
  sessionId: string;
  markdown: string;
  topic?: string;
  kind?: MemoryFactKind;
  turnStart?: number;
  turnEnd?: number;
}

/** Draft facts the provider read out of a session. Nothing is saved yet. */
export interface FactProposal {
  sessionId: string;
  facts: { topic: string; kind: Exclude<MemoryFactKind, 'fact'>; markdown: string; turnStart: number; turnEnd: number }[];
  costCents: number;
  remainingCents: number;
}
