import { maskedSourcePath } from "./records.js";
import { uuidV7 } from "../ids.js";

/** The proposals in the order they were offered, a single one included. */
export function proposalList(proposed: string | readonly string[]): readonly string[] {
  return typeof proposed === "string" ? [proposed] : proposed;
}

/**
 * The first proposed session id that no other identity holds.
 *
 * The pipeline proposes the session an artifact was linked to last time,
 * because a re-parse should land where the first parse did. That stops being
 * true when a parser learns to tell two conversations apart that it used to
 * merge: Claude Code subagent transcripts were all filed under their parent's
 * session, and re-parsing one under its own identity proposed the parent's
 * session id again, which would have merged it straight back. A proposal some
 * other identity already holds is therefore skipped. A fresh id is the answer
 * when every proposal is taken, because merging is the one wrong answer.
 */
export function firstUnheld(proposed: string | readonly string[], held: ReadonlySet<string>): string {
  return proposalList(proposed).find((sessionId) => !held.has(sessionId)) ?? uuidV7();
}

/** Only machine-scoped fallback identities can use the path mask. A provider's
 * opaque native id and a file uploaded without a machine stay untouched. */
export function pathIdentity(native: string): { prefix: string; masked: string } | null {
  const match = /^(path:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}:)(.+)$/iu.exec(native);
  if (!match) return null;
  const [, prefix, path] = match;
  if (!prefix || !path) return null;
  if (/^\/home\/\[REDACTED_USER\]\/[a-f0-9]{64}\/[^/]+$/u.test(path)) return { prefix, masked: native };
  const mask = maskedSourcePath(path);
  return mask ? { prefix, masked: prefix + mask } : null;
}

/** Reserved for old owner links retained after an explicitly verified merge.
 * These rows never represent an uploaded provider. Follow once on reads only. */
export const SESSION_LINK = "memoar-session-link";
