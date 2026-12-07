/**
 * Which sessions belong to another one: a sub-agent to the session that ran
 * it, and a continuation to the part of the conversation before it.
 *
 * Parsers record the link in their own `ext` namespace, by the native id the
 * tool gave the other conversation, because that is all a transcript knows.
 * Which archive session holds that id is decided here, over every session of
 * the account, so the answer does not depend on which file was parsed first.
 */

/** The few columns of a session this needs, never its turns. */
export interface LineageRow {
  id: string;
  tool: string;
  machineId: string | null;
  workspace: string;
  nativeSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  ext: Record<string, unknown> | null;
}

export type StatedRelation =
  | { kind: "subagent"; parentNativeSessionId: string | null }
  | { kind: "continuation"; previousNativeSessionId: string | null };

/** A transcript from before compaction moved into one file is continued within this long. */
const CONTINUATION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The carried-over summary can be stamped a moment before the last turn it summarises. */
const CONTINUATION_SLACK_MS = 2 * 60 * 1000;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** What a session's own ext says it is to another conversation, if anything. */
export function statedRelation(ext: Record<string, unknown> | null | undefined): StatedRelation | null {
  const claudeCode = record(ext?.claudeCode);
  if (claudeCode) {
    const parent = text(claudeCode.parentNativeSessionId) ?? text(claudeCode.spawnedBy);
    if (parent) return { kind: "subagent", parentNativeSessionId: parent };
    const derived = record(claudeCode.derivedFrom);
    const previous = text(derived?.nativeSessionId);
    if (previous) return { kind: "continuation", previousNativeSessionId: previous };
    if (claudeCode.continuation === true) return { kind: "continuation", previousNativeSessionId: null };
  }
  const codex = record(ext?.codex);
  if (codex && text(codex.subagent)) return { kind: "subagent", parentNativeSessionId: text(codex.parentNativeSessionId) };
  return null;
}

const nativeKey = (tool: string, native: string) => `${tool}\u0000${native}`;
const byStart = (left: LineageRow, right: LineageRow) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);

export class SessionLineage {
  private readonly rows = new Map<string, LineageRow>();
  private readonly parents = new Map<string, string>();
  private readonly children = new Map<string, LineageRow[]>();
  private readonly previous = new Map<string, string>();
  private readonly next = new Map<string, string>();

  constructor(rows: readonly LineageRow[]) {
    const byNative = new Map<string, LineageRow>();
    for (const row of rows) {
      this.rows.set(row.id, row);
      if (row.nativeSessionId) byNative.set(nativeKey(row.tool, row.nativeSessionId), row);
    }
    const relations = new Map(rows.map((row) => [row.id, statedRelation(row.ext)]));
    for (const row of rows) {
      const relation = relations.get(row.id);
      if (relation?.kind !== "subagent" || !relation.parentNativeSessionId) continue;
      const parent = byNative.get(nativeKey(row.tool, relation.parentNativeSessionId));
      if (!parent || parent.id === row.id) continue;
      this.parents.set(row.id, parent.id);
      this.children.set(parent.id, [...(this.children.get(parent.id) ?? []), row]);
    }
    for (const list of this.children.values()) list.sort(byStart);
    // Oldest first, so a later continuation never takes a part an earlier one needed.
    for (const row of [...rows].sort(byStart)) {
      const relation = relations.get(row.id);
      if (relation?.kind !== "continuation" || this.parents.has(row.id)) continue;
      const earlier = relation.previousNativeSessionId
        ? byNative.get(nativeKey(row.tool, relation.previousNativeSessionId))
        : this.inferPrevious(row, rows, relations);
      if (!earlier || earlier.id === row.id || this.next.has(earlier.id) || this.reaches(earlier.id, row.id)) continue;
      this.previous.set(row.id, earlier.id);
      this.next.set(earlier.id, row.id);
    }
  }

  /**
   * The part before a continuation that names none: the session on the same
   * machine and project, from the same tool, that was last active closest
   * before the continuation began, within a day.
   */
  private inferPrevious(row: LineageRow, rows: readonly LineageRow[], relations: ReadonlyMap<string, StatedRelation | null>): LineageRow | undefined {
    const start = Date.parse(row.createdAt);
    let best: LineageRow | undefined;
    for (const candidate of rows) {
      if (candidate.id === row.id || candidate.tool !== row.tool || candidate.machineId !== row.machineId) continue;
      if (candidate.workspace !== row.workspace || relations.get(candidate.id)?.kind === "subagent") continue;
      if (this.next.has(candidate.id)) continue;
      const end = Date.parse(candidate.updatedAt);
      if (end > start + CONTINUATION_SLACK_MS || end < start - CONTINUATION_WINDOW_MS) continue;
      if (Date.parse(candidate.createdAt) >= start) continue;
      if (!best || end > Date.parse(best.updatedAt)) best = candidate;
    }
    return best;
  }

  /** Whether following `next` from `from` arrives at `to`, which would close a loop. */
  private reaches(from: string, to: string): boolean {
    const seen = new Set<string>();
    for (let at: string | undefined = from; at && !seen.has(at); at = this.previous.get(at)) {
      if (at === to) return true;
      seen.add(at);
    }
    return false;
  }

  /** Sessions a list leaves out: sub-agents of an archived session, and parts continued later. */
  hidden(): string[] {
    return [...new Set([...this.parents.keys(), ...this.next.keys()])];
  }

  parentOf(id: string): string | null {
    return this.parents.get(id) ?? null;
  }

  previousOf(id: string): string | null {
    return this.previous.get(id) ?? null;
  }

  nextOf(id: string): string | null {
    return this.next.get(id) ?? null;
  }

  /** The sessions this one ran, oldest first. */
  subagentsOf(id: string): string[] {
    return (this.children.get(id) ?? []).map((row) => row.id);
  }

  /** Every part of the conversation this session belongs to, oldest first. */
  chainOf(id: string): string[] {
    let first = id;
    const seen = new Set([id]);
    for (let at = this.previous.get(first); at && !seen.has(at); at = this.previous.get(at)) {
      seen.add(at);
      first = at;
    }
    const chain = [first];
    for (let at = this.next.get(first); at && !chain.includes(at); at = this.next.get(at)) chain.push(at);
    return chain;
  }
}
