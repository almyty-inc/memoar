/** Public session pages, as the API describes them (PublicShare, PublicSessionView). */

export interface PublicShareOptions {
  hideThinking: boolean;
  hideToolOutputs: boolean;
  hiddenTurnIds: string[];
  hiddenBlockIds: string[];
  allowIndexing: boolean;
}

export interface PublicShare {
  id: string;
  sessionId: string;
  slug: string;
  status: 'active' | 'unpublished' | 'expired';
  options: PublicShareOptions;
  title: string | null;
  createdAt: string;
  publishedAt: string;
  expiresAt: string | null;
  viewCount: number;
}

export type PublicBlockKind = 'text' | 'thinking' | 'tool_call' | 'tool_result' | 'diff' | 'artifact' | 'attachment' | 'error' | 'system';

export interface PublicBlock {
  id: string;
  kind: PublicBlockKind;
  text?: string;
  name?: string;
  language?: string;
}

export interface PublicTurn {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  createdAt: string;
  model?: string;
  blocks: PublicBlock[];
}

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
  /** Only on a published page. */
  publishedAt?: string;
  allowIndexing?: boolean;
}

/** The address of a public page on this web app. */
export function publicPageUrl(slug: string): string {
  return `${window.location.origin}/s/${slug}`;
}
