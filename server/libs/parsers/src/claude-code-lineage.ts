import { isRecord, stringValue } from "./common.js";

/**
 * How a Claude Code transcript relates to another conversation, beyond being
 * a subagent (see `claudeCodeIdentity`).
 *
 * Two shapes were seen on a real machine:
 *
 * - A `derived-from` line names the conversation this one came out of. With
 *   `via: "subprocess"` it is a `claude -p` run started by another session,
 *   which is that session's child. Any other `via` (`compact` was seen) names
 *   an earlier part of the same conversation, unless it names this file itself.
 * - Before compaction moved into the same file, Claude Code started a new
 *   transcript when the context ran out, and the first thing in it was the
 *   summary of the old one: "This session is being continued from a previous
 *   conversation that ran out of context". Nothing in such a file names its
 *   predecessor, so it is only marked as a continuation, and the archive finds
 *   the earlier part by machine, project and time.
 */
export interface ClaudeCodeLineage {
  spawnedBy?: string;
  derivedFrom?: { nativeSessionId: string; via: string };
  continuation?: true;
}

export const CONTINUATION_PREFIX = "This session is being continued from a previous conversation";

/** The lineage a transcript states, or null when it is a conversation of its own. */
export function claudeCodeLineage(records: readonly Record<string, unknown>[], ownSessionId: string | null): ClaudeCodeLineage | null {
  const lineage: ClaudeCodeLineage = {};
  for (const record of records) {
    if (record.type !== "derived-from" || !Array.isArray(record.sessions)) continue;
    for (const entry of record.sessions as unknown[]) {
      if (!isRecord(entry)) continue;
      const id = stringValue(entry, "id");
      const via = stringValue(entry, "via") ?? "unknown";
      if (!id || id === ownSessionId) continue;
      if (via === "subprocess") lineage.spawnedBy ??= id;
      else lineage.derivedFrom ??= { nativeSessionId: id, via };
    }
  }
  if (!lineage.derivedFrom && startsAsContinuation(records)) lineage.continuation = true;
  return Object.keys(lineage).length > 0 ? lineage : null;
}

/**
 * The parent of a subagent transcript that names no agent id, from where the
 * file sits: `<project>/<parent session id>/subagents/…`. The seed's fallback
 * identity is `path:<machine>:<path>`, so the path is in it.
 */
export function subagentParentFromPath(seedNativeSessionId: string | undefined): string | null {
  const match = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/subagents\//iu.exec(seedNativeSessionId ?? "");
  return match?.[1] ?? null;
}

/** Whether the first message anybody could have typed is the carried-over summary. */
function startsAsContinuation(records: readonly Record<string, unknown>[]): boolean {
  for (const record of records) {
    if (record.type !== "user" || !isRecord(record.message)) continue;
    if (record.isMeta === true) continue;
    if (record.isCompactSummary === true) return true;
    const text = firstText(record.message.content);
    if (text === null) continue;
    return text.trimStart().startsWith(CONTINUATION_PREFIX);
  }
  return false;
}

function firstText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  for (const block of content as unknown[]) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") return block.text;
  }
  return null;
}
