import type { ContentBlockKind, Turn } from "../../libs/canonical/src/generated.js";

/** What the owner chose to leave out of the public page. */
export interface PublicShareOptions {
  hideThinking: boolean;
  hideToolOutputs: boolean;
  /** Turns the owner hid one by one, by turn id. */
  hiddenTurnIds: string[];
  /** Single blocks the owner hid, by block id, such as one tool output. */
  hiddenBlockIds: string[];
  /** Search engines may index the page. Off unless the owner ticks it. */
  allowIndexing: boolean;
}

export const DEFAULT_PUBLIC_OPTIONS: PublicShareOptions = {
  hideThinking: true,
  hideToolOutputs: false,
  hiddenTurnIds: [],
  hiddenBlockIds: [],
  allowIndexing: false,
};

export interface PublicBlock {
  id: string;
  kind: ContentBlockKind;
  text?: string;
  /** The tool a call or result belongs to. */
  name?: string;
  language?: string;
}

export interface PublicTurn {
  id: string;
  role: Turn["role"];
  createdAt: string;
  model?: string;
  blocks: PublicBlock[];
}

/**
 * Everything a public page shows, and nothing else.
 *
 * No ids of the owner, their machine, tenant or account, and no workspace
 * path: the project is the last segment of it. Taken when the owner
 * publishes, so turns added later do not appear until they update the copy.
 */
export interface PublicSessionView {
  title: string;
  agent: string;
  project: string | null;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  tokens: { input: number; output: number };
  models: string[];
  turns: PublicTurn[];
}

export interface PublicShareRecord {
  id: string;
  tenantId: string;
  sessionId: string;
  /** The random part of the public address, `/s/<slug>`. */
  slug: string;
  status: "active" | "unpublished";
  options: PublicShareOptions;
  /** Cleared on unpublish, so nothing of the session outlives the link. */
  snapshot: PublicSessionView | null;
  createdAt: string;
  /** When the snapshot was taken. */
  publishedAt: string;
  expiresAt: string | null;
  viewCount: number;
}
