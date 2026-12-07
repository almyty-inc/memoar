import type { ContentBlock, SessionTurn } from '../../lib/types';

export type ToolResult = Extract<ContentBlock, { kind: 'tool_result' }>;

/**
 * One turn as the transcript draws it: the blocks left once a result has been
 * moved into its call, and the results its own calls produced.
 */
export interface TurnView {
  turn: SessionTurn;
  blocks: ContentBlock[];
  /** Results for the calls in this turn only, in call order. */
  results: ReadonlyMap<string, ToolResult>;
}

const NO_RESULTS: ReadonlyMap<string, ToolResult> = new Map();

/**
 * The turns, with each tool result folded into the call that produced it.
 *
 * `previous` is the last answer. A turn whose blocks and results did not change
 * gets its old view back, object for object, so a memoised row skips it when a
 * page is appended. A call whose result arrives in the next page is the one
 * row that draws again.
 */
export function buildTurnViews(turns: readonly SessionTurn[], previous: readonly TurnView[] = []): TurnView[] {
  const callIds = new Set<string>();
  const byCall = new Map<string, ToolResult>();
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'tool_call') callIds.add(block.callId);
      else if (block.kind === 'tool_result') byCall.set(block.callId, block);
    }
  }
  const before = new Map(previous.map((view) => [view.turn.id, view]));
  const views: TurnView[] = [];
  for (const turn of turns) {
    const blocks = turn.blocks.filter((block) => !(block.kind === 'tool_result' && callIds.has(block.callId)));
    if (blocks.length === 0) continue;
    const results = resultsFor(blocks, byCall);
    const old = before.get(turn.id);
    if (old && old.turn === turn && sameList(old.blocks, blocks) && sameResults(old.results, results)) views.push(old);
    else views.push({ turn, blocks, results });
  }
  return views;
}

function resultsFor(blocks: readonly ContentBlock[], byCall: ReadonlyMap<string, ToolResult>): ReadonlyMap<string, ToolResult> {
  let found: Map<string, ToolResult> | null = null;
  for (const block of blocks) {
    if (block.kind !== 'tool_call') continue;
    const result = byCall.get(block.callId);
    if (!result) continue;
    found ??= new Map();
    found.set(block.callId, result);
  }
  return found ?? NO_RESULTS;
}

function sameList<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function sameResults(left: ReadonlyMap<string, ToolResult>, right: ReadonlyMap<string, ToolResult>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) if (right.get(key) !== value) return false;
  return true;
}
