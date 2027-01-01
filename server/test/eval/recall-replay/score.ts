// Scores every sampled prompt with both deciders and keeps the ranked items.
import type { CandidateRecord, Decider } from "../../../src/recall/types.js";
import type { ReplayPrompt, ReplaySpan } from "./corpus.js";
import { poolFor } from "./corpus.js";
import type { ReplayEmbedder } from "./embedder.js";
import { staleAt, type JudgedCorpus } from "./judge.js";
import { excerpt, type RankedItem } from "./select.js";

/** The most items kept per prompt and decider, for the sheet and for packing. */
export const KEEP_RANKED = 10;

export interface ScoredItem extends RankedItem {
  sessionId: string;
  turnStart: number;
  turnEnd: number;
  writtenAt: string;
  role: string;
  outcome: string;
  staleAtPrompt: boolean;
}

export interface PromptScores {
  promptId: string;
  poolSize: number;
  /** Items the decider could rank: every span for the baseline, live candidates for the encoder. */
  rankable: number;
  latencyMs: number;
  items: ScoredItem[];
}

export interface DeciderRun {
  name: string;
  decider: Decider;
  corpus: JudgedCorpus;
  /** Whether only live typed candidates may surface, or every span. */
  candidatesOnly: boolean;
}

function itemOf(cue: string, span: ReplaySpan, row: CandidateRecord | undefined, score: number, stale: boolean): ScoredItem {
  return {
    key: span.key, score, excerpt: excerpt(cue, span.text), sessionId: span.sessionId, turnStart: span.turnStart,
    turnEnd: span.turnEnd, writtenAt: span.writtenAt, role: row?.role ?? "none", outcome: row?.outcome ?? "open", staleAtPrompt: stale,
  };
}

/**
 * Ranks one prompt's pool. The timed part is what would run per prompt on
 * the machine: the cue is embedded and every rankable candidate scored. The
 * candidates' own vectors are the local index, built at sync time.
 */
export async function scorePrompt(run: DeciderRun, embedder: ReplayEmbedder, prompt: ReplayPrompt, spans: readonly ReplaySpan[]): Promise<PromptScores> {
  const pool = poolFor(prompt, spans);
  const rankable = pool.filter((span) => {
    if (!run.candidatesOnly) return true;
    const row = run.corpus.byKey.get(span.key);
    return row !== undefined && row.role !== "none" && !staleAt(run.corpus, row, prompt.at);
  });
  const cue = embedder.cue(prompt.text);
  const started = process.hrtime.bigint();
  const scores = await run.decider.relevance(cue, rankable.map((span) => ({ key: span.key, text: span.text })));
  const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;
  const order = rankable.map((span, index) => ({ span, score: scores[index]! })).sort((a, b) => b.score - a.score).slice(0, KEEP_RANKED);
  return {
    promptId: prompt.id,
    poolSize: pool.length,
    rankable: rankable.length,
    latencyMs,
    items: order.map(({ span, score }) => {
      const row = run.corpus.byKey.get(span.key);
      return itemOf(prompt.text, span, row, score, row ? staleAt(run.corpus, row, prompt.at) : false);
    }),
  };
}
