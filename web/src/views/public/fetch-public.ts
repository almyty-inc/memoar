import type { PublicBlock, PublicSessionView, PublicTurn } from '../../lib/public-share';

export class PublicPageMissing extends Error {}

interface CanonicalBlock { id: string; kind: PublicBlock['kind']; text?: string; name?: string; language?: string }
interface CanonicalTurn { id: string; role: PublicTurn['role']; createdAt: string; model?: string; blocks: CanonicalBlock[] }
interface CanonicalSession {
  title: string;
  source: { tool: string };
  workspace?: { path?: string };
  createdAt: string;
  updatedAt: string;
  models?: string[];
  tokenTotals?: { input: number; output: number };
  turns: CanonicalTurn[];
}

/**
 * A private share link's session, shown the way a public page is.
 *
 * Links made before public pages existed point at `/s/<token>` too, and the
 * web app had no page there. The server has already masked the session. Here
 * only thinking and the agent's plumbing are left out, as on a public page.
 */
export function viewFromCanonical(session: CanonicalSession): PublicSessionView {
  const turns: PublicTurn[] = session.turns
    .filter((turn) => turn.role !== 'system')
    .map((turn) => ({
      id: turn.id, role: turn.role, createdAt: turn.createdAt, ...(turn.model ? { model: turn.model } : {}),
      blocks: turn.blocks
        .filter((block) => block.kind !== 'system' && block.kind !== 'thinking')
        .map(({ id, kind, text, name, language }) => ({ id, kind, ...(text ? { text } : {}), ...(name ? { name } : {}), ...(language ? { language } : {}) })),
    }))
    .filter((turn) => turn.blocks.length > 0);
  return {
    title: session.title,
    agent: session.source.tool,
    project: session.workspace?.path?.split(/[\\/]/u).filter(Boolean).pop() ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turnCount: turns.length,
    tokens: { input: session.tokenTotals?.input ?? 0, output: session.tokenTotals?.output ?? 0 },
    models: session.models ?? [],
    turns,
    allowIndexing: false,
  };
}

/**
 * Reads a public page without signing in. A slug that is not a public page is
 * tried as a private share link before the page says it is gone.
 */
export async function fetchPublicSession(apiBase: string, slug: string): Promise<PublicSessionView> {
  const base = apiBase.replace(/\/$/u, '');
  const encoded = encodeURIComponent(slug);
  const page = await fetch(`${base}/public/sessions/${encoded}`, { headers: { Accept: 'application/json' } });
  if (page.ok) return (await page.json()) as PublicSessionView;
  if (page.status === 429) throw new Error('Too many visits from this address. Try again in a minute.');
  if (page.status !== 404) throw new Error('This page could not be loaded.');
  const link = await fetch(`${base}/shares/${encoded}`, { headers: { Accept: 'application/json' } });
  if (link.ok) return viewFromCanonical(((await link.json()) as { session: CanonicalSession }).session);
  throw new PublicPageMissing('This page is not available. It may have been unpublished or expired.');
}
