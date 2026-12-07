import type { ArchivedSession } from "../archive-store.js";
import { maskLiterals, type SecretPattern } from "../redaction.js";
import type { PublicBlock, PublicSessionView, PublicShareOptions, PublicTurn } from "./public-share.records.js";

/**
 * The project a session belongs to, by name only.
 *
 * The last segment of the workspace path, or of the git remote. The full path
 * names the account it was captured under (`/Users/<name>/...`), which a
 * public page has no reason to show.
 */
export function projectName(session: ArchivedSession, patterns: readonly SecretPattern[]): string | null {
  const source = session.workspace.gitRemote ?? session.workspace.path;
  const segment = source.replace(/\.git$/u, "").split(/[\\/:]/u).filter(Boolean).pop();
  if (!segment) return null;
  const masked = maskLiterals(segment, patterns);
  return masked.includes("[REDACTED") ? null : masked;
}

function keepBlock(block: ArchivedSession["turns"][number]["blocks"][number], options: PublicShareOptions): boolean {
  if (options.hiddenBlockIds.includes(block.id)) return false;
  // Injected context and system prompts are the agent's plumbing, not the
  // conversation, and they carry the most of somebody's environment.
  if (block.kind === "system") return false;
  if (block.kind === "thinking" && options.hideThinking) return false;
  if (block.kind === "tool_result" && options.hideToolOutputs) return false;
  return true;
}

function publicBlock(block: ArchivedSession["turns"][number]["blocks"][number]): PublicBlock {
  return {
    id: block.id,
    kind: block.kind,
    ...(typeof block.text === "string" ? { text: block.text } : {}),
    ...(block.name ? { name: block.name } : {}),
    ...(block.language ? { language: block.language } : {}),
  };
}

/**
 * The public page of a session that has already been through the redaction
 * projection: masks applied, tenant patterns masked, raw tool payloads gone.
 *
 * Only text, a tool's name and a code language leave. Block `data` and `ext`
 * do not, because the projection masks their strings but they are the
 * parser's internals, and nothing on the page needs them.
 */
export function buildPublicSnapshot(
  projected: ArchivedSession,
  options: PublicShareOptions,
  project: string | null,
): PublicSessionView {
  const turns: PublicTurn[] = [];
  for (const turn of projected.turns) {
    if (turn.role === "system" || options.hiddenTurnIds.includes(turn.id)) continue;
    const blocks = turn.blocks.filter((block) => keepBlock(block, options)).map(publicBlock);
    if (blocks.length === 0) continue;
    turns.push({ id: turn.id, role: turn.role, createdAt: turn.createdAt, ...(turn.model ? { model: turn.model } : {}), blocks });
  }
  return {
    title: projected.title,
    agent: projected.source.tool,
    project,
    createdAt: projected.createdAt,
    updatedAt: projected.updatedAt,
    turnCount: turns.length,
    tokens: { input: projected.tokenTotals.input, output: projected.tokenTotals.output },
    models: [...projected.models],
    turns,
  };
}
