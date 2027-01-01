import type { TenantContext } from "../store/context.js";
import { overlapOf, tokens } from "./deciders/rules.js";
import { hasWorkspace } from "./scope.js";
import type { CandidateWithText, JudgmentKey, RecallCandidateStore } from "./store.js";
import type { CandidateRecord, Decider } from "./types.js";

export interface SupersessionOptions {
  /** How far back a new candidate looks for the ones it may replace. */
  readonly windowDays: number;
  /** The most older candidates one new candidate is compared with. */
  readonly windowSize: number;
  /**
   * The least word overlap a pair needs before the decider is asked. Cheap,
   * and it keeps the pair count near linear in the number of new candidates.
   */
  readonly minOverlap: number;
}

export const SUPERSESSION_DEFAULTS: SupersessionOptions = { windowDays: 180, windowSize: 50, minOverlap: 0.2 };

const DAY_MS = 86_400_000;
/** The most rows one pass reads back, text included. */
const MOST_WINDOW_ROWS = 5_000;

/**
 * Marks older candidates stale when a newer one replaces or contradicts
 * them: within the same workspace, or within the archive for sessions that
 * have none. Pairwise, within a bounded window, and only between candidates
 * of the same role: a decision replaces a decision, a constraint a
 * constraint. Only the candidate row changes.
 */
export class SupersessionPass {
  constructor(
    private readonly store: RecallCandidateStore,
    private readonly decider: Decider,
    private readonly options: SupersessionOptions = SUPERSESSION_DEFAULTS,
  ) {}

  async run(context: TenantContext, fresh: readonly CandidateRecord[], key: JudgmentKey): Promise<number> {
    const kept = fresh.filter((candidate) => candidate.role !== "none");
    if (kept.length === 0) return 0;
    const byWorkspace = new Map<string, CandidateRecord[]>();
    for (const candidate of kept) byWorkspace.set(candidate.workspace, [...byWorkspace.get(candidate.workspace) ?? [], candidate]);
    let marked = 0;
    for (const [workspace, group] of byWorkspace) marked += await this.workspace(context, workspace, group, key);
    return marked;
  }

  private async workspace(context: TenantContext, workspace: string, fresh: readonly CandidateRecord[], key: JudgmentKey): Promise<number> {
    const times = fresh.map((candidate) => Date.parse(candidate.writtenAt));
    const reach = this.options.windowDays * DAY_MS;
    // Both directions: sessions arrive out of order, and a reprocess judges an
    // old session after newer ones, so a fresh candidate can be the one replaced.
    const window = await this.store.candidates(context, {
      ...key,
      // A session without a workspace has no narrower pool: its candidates are
      // compared across the archive, within the same bounded window.
      scope: { tier: hasWorkspace(workspace) ? "workspace" : "archive", workspace, repoKey: null },
      before: new Date(Math.max(...times) + reach).toISOString(),
      after: new Date(Math.min(...times) - reach).toISOString(),
      limit: Math.min(MOST_WINDOW_ROWS, this.options.windowSize * Math.max(4, fresh.length)),
      includeStale: false,
    });
    const byId = new Map(window.map((candidate) => [candidate.id, candidate]));
    // Each text is tokenized once, however many pairs it is part of.
    const words = new Map<string, ReadonlySet<string>>();
    const wordsOf = (candidate: CandidateWithText): ReadonlySet<string> => {
      let found = words.get(candidate.id);
      if (!found) words.set(candidate.id, found = tokens(candidate.text));
      return found;
    };
    const pairs = new Map<string, { older: CandidateWithText; newer: CandidateWithText }>();
    for (const candidate of fresh) {
      const self = byId.get(candidate.id);
      if (!self) continue;
      const at = Date.parse(self.writtenAt);
      const near = window.filter((other) => other.role === self.role && other.id !== self.id && other.spanHash !== self.spanHash
        && Math.abs(Date.parse(other.writtenAt) - at) <= reach
        && overlapOf(wordsOf(other), wordsOf(self)) >= this.options.minOverlap);
      // The window is newest first: the nearest older ones lead, the nearest newer ones trail.
      const older = near.filter((other) => isOlder(other, self)).slice(0, this.options.windowSize);
      const newer = near.filter((other) => isOlder(self, other)).slice(-this.options.windowSize);
      for (const other of older) pairs.set(`${other.id}|${self.id}`, { older: other, newer: self });
      for (const other of newer) pairs.set(`${self.id}|${other.id}`, { older: self, newer: other });
    }
    if (pairs.size === 0) return 0;
    const list = [...pairs.values()];
    const scores = await this.decider.supersedes(list.map((pair) => ({
      older: { key: pair.older.spanHash, text: pair.older.text },
      newer: { key: pair.newer.spanHash, text: pair.newer.text },
    })));
    const marks = new Map<string, string>();
    list.forEach((pair, index) => {
      if (scores[index]! >= this.decider.supersedeAt && !marks.has(pair.older.id)) marks.set(pair.older.id, pair.newer.id);
    });
    await this.store.markStale(context, [...marks].map(([id, staleBy]) => ({ id, staleBy })));
    return marks.size;
  }
}

/** Written earlier, or at the same instant but earlier in the same session. */
function isOlder(candidate: CandidateRecord, newer: CandidateRecord): boolean {
  const left = Date.parse(candidate.writtenAt);
  const right = Date.parse(newer.writtenAt);
  if (left !== right) return left < right;
  return candidate.sessionId === newer.sessionId && candidate.passageOrdinal < newer.passageOrdinal;
}
