export type ImportSource = 'canonical' | 'cass' | 'claude-code' | 'codex' | 'antigravity-cli' | 'cursor' | 'chatgpt-export';

export type ImportStage = 'hashing' | 'uploading' | 'queued' | 'processing' | 'ready';

/** What `GET /mcp/status` answers. */
export interface McpStatus {
  available: boolean;
  contractVersion: string;
  tools: string[];
}

/** What `GET /auth/device/{userCode}` answers: a terminal waiting to be signed in. */
export interface DeviceSignIn {
  userCode: string;
  clientName: string;
  createdAt: string;
  expiresAt: string;
}

/** What `GET /oauth/requests/{handle}` answers: an MCP connector asking for access. */
export interface OAuthConsentRequest {
  /** Chosen by the client when it registered, so the page also shows redirectHost. */
  clientName: string;
  clientUri: string | null;
  redirectHost: string;
  scopes: string[];
  expiresAt: string;
}

/** One entry of `GET /oauth/apps`. */
export interface ConnectedApp {
  id: string;
  clientName: string;
  clientUri: string | null;
  scopes: string[];
  connectedAt: string;
  lastUsedAt: string | null;
}

/** What `GET /capabilities` answers. */
export interface ArchiveCapabilities {
  contractVersion: string;
  connectors: string[];
  connectorCount: number;
  uploadFormats: string[];
  /** Absent on a deployment that predates it, which means all false. */
  ingest?: { zstd: boolean; append: boolean; attachments: boolean; maxArtifactBytes: number; commitLinks?: boolean };
}

export interface TenantSettings {
  redaction: { secretScan: boolean; pathScan: boolean; emailScan: boolean; customPatterns: string[] };
  retention: { policy: 'indefinite' | 'days'; days?: number; exemptCollected: boolean };
  updatedAt: string | null;
}


/**
 * Distillation reads sessions with a language model to leave durable notes
 * behind. It is the only feature that sends archived content anywhere else, so
 * the account chooses the provider and brings the key.
 *
 * The key itself never appears here. `keySet` says whether one is stored and
 * `keyHint` is its last four characters, which is enough to recognise which key
 * it is and not enough to use it.
 */
export type DistillationProviderName =
  | 'none' | 'anthropic' | 'openai' | 'mistral' | 'groq' | 'openrouter' | 'deepseek'
  | 'together' | 'gemini' | 'ollama' | 'lmstudio' | 'openai-compatible';

export interface DistillationSettings {
  enabled: boolean;
  provider: DistillationProviderName;
  model: string | null;
  /** Where requests go. Null means the provider's preset address. Absent from older servers. */
  baseUrl?: string | null;
  keySet: boolean;
  keyHint: string | null;
  monthlyBudgetCents: number;
  monthlySpentCents: number;
  remainingCents: number;
  budgetWindowStartedAt: string;
}

/** A provider to ask before saving it. `apiKey` absent means the stored key. */
export interface DistillationConnection {
  provider: Exclude<DistillationProviderName, 'none'>;
  baseUrl?: string | null;
  apiKey?: string;
  model?: string | null;
}

export interface DistillationModel {
  id: string;
  label?: string;
}

export interface DistillationTestResult {
  ok: boolean;
  message: string;
  model?: string;
}

/** What the deployment accepts. `oauth` lists only configured providers. */
export interface AuthMethods {
  password: boolean;
  signup: 'open' | 'closed';
  oauth: Array<'github' | 'google'>;
}

export interface RawArtifactStatus {
  sha256: string;
  status: 'stored' | 'queued' | 'parsed' | 'unknown_format' | 'failed' | 'stored_attachment';
  sessionIds: string[];
  source: string;
  sourcePath: string | null;
  capturedAt: string;
  diagnostic: string | null;
}

export interface ImportProgress {
  stage: ImportStage;
  detail: string;
}
