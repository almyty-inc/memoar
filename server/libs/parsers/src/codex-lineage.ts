import { isRecord, stringValue } from "./common.js";

/** The model Codex's approval reviewer runs on. */
export const CODEX_AUTO_REVIEW_MODEL = "codex-auto-review";

/**
 * Whose sub-agent a Codex rollout is, when it is one.
 *
 * Codex writes a rollout of its own for work it hands to a sub-agent. The
 * approval reviewer (the "guardian") is the common one: on a real machine 17
 * rollouts opened with
 *
 *   "source": {"subagent": {"other": "guardian"}},
 *   "thread_source": "guardian_review",
 *   "parent_thread_id": "<the id of the conversation it reviewed>",
 *
 * and ran on `codex-auto-review`. Its user turns are the reviewed agent's
 * history, so read as a session of its own it was a list of "Codex approval
 * review" rows nobody had started. `subagent` is the kind Codex names, and
 * the parent is the `id` of the rollout that spawned it.
 */
export interface CodexLineage {
  subagent: string;
  parentNativeSessionId?: string;
}

export function codexLineage(meta: Record<string, unknown>, models: readonly string[]): CodexLineage | null {
  const parent = stringValue(meta, "parent_thread_id") ?? spawnedBy(meta.source);
  const kind = subagentKind(meta.source) ?? threadKind(stringValue(meta, "thread_source"))
    ?? (models.includes(CODEX_AUTO_REVIEW_MODEL) ? "guardian" : null)
    ?? (parent ? "subagent" : null);
  if (!kind) return null;
  return { subagent: kind, ...(parent ? { parentNativeSessionId: parent } : {}) };
}

/** `{"subagent": "review"}` or `{"subagent": {"other": "guardian"}}` and the like. */
function subagentKind(source: unknown): string | null {
  if (!isRecord(source) || source.subagent === undefined) return null;
  const value = source.subagent;
  if (typeof value === "string") return value;
  if (!isRecord(value)) return "subagent";
  const other = stringValue(value, "other");
  if (other) return other;
  return Object.keys(value)[0] ?? "subagent";
}

/** `{"subagent": {"thread_spawn": {"parent_thread_id": "…"}}}` names its parent inside. */
function spawnedBy(source: unknown): string | null {
  if (!isRecord(source) || !isRecord(source.subagent)) return null;
  const spawn = source.subagent.thread_spawn;
  return isRecord(spawn) ? stringValue(spawn, "parent_thread_id") : null;
}

function threadKind(threadSource: string | null): string | null {
  if (!threadSource || threadSource === "user" || threadSource === "chatgpt_handoff") return null;
  return threadSource === "guardian_review" ? "guardian" : null;
}
