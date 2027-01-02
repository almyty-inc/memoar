export interface RerankCandidate {
  readonly id: string;
  readonly text: string;
}

export interface RerankOutcome {
  /** Candidate ids, best first. Always every input id, exactly once. */
  readonly order: readonly string[];
  /** Cross-encoder score per id that was scored. */
  readonly scores: ReadonlyMap<string, number>;
  /** How many leading input candidates were scored. The rest keep input order. */
  readonly scored: number;
  /** Why fewer than all candidates were scored, if so. */
  readonly skipped: "budget" | "busy" | "error" | undefined;
}

/**
 * Reorders first-stage results with a cross encoder. Implementations never
 * throw for budget or model trouble: they return the input order instead, so a
 * search still answers when reranking cannot.
 */
export interface Reranker {
  readonly name: string;
  /** Leading first-stage results offered to the reranker. Defaults to RERANK_DEPTH. */
  readonly depth?: number | undefined;
  rerank(query: string, candidates: readonly RerankCandidate[]): Promise<RerankOutcome>;
}

/** Scores one query against passages, higher is more relevant. */
export type PairScorer = (query: string, passages: readonly string[]) => Promise<number[]>;

export interface BudgetOptions {
  /** Wall-clock budget for one rerank call, including waiting for the model. */
  readonly budgetMs: number;
  /** Pairs scored per model call. Smaller chunks stop closer to the budget. */
  readonly chunk: number;
  /** Below this many affordable pairs reranking is skipped. */
  readonly minPairs: number;
  readonly now?: () => number;
  /**
   * Loads the model. Searches never wait for it: until it resolves, calls
   * return the input order marked "busy". Load time never enters the learned
   * pair cost.
   */
  readonly load?: () => Promise<unknown>;
  /** See Reranker.depth. */
  readonly depth?: number;
}

const DEFAULTS: BudgetOptions = { budgetMs: 300, chunk: 6, minPairs: 3 };

function unchanged(candidates: readonly RerankCandidate[], skipped: RerankOutcome["skipped"]): RerankOutcome {
  return { order: candidates.map((candidate) => candidate.id), scores: new Map(), scored: 0, skipped };
}

/**
 * Keeps reranking inside a strict time budget on one CPU. It learns the cost
 * of a pair from earlier calls, scores only as many leading candidates as the
 * remaining budget affords, stops between chunks once the budget is spent, and
 * runs one call at a time so concurrent searches do not share the core.
 */
export class BudgetedReranker implements Reranker {
  private readonly options: BudgetOptions;
  private msPerPair: number | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private loaded: Promise<unknown> | null = null;
  private ready: boolean;

  constructor(readonly name: string, private readonly scorer: PairScorer, options: Partial<BudgetOptions> = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.ready = !options.load;
  }

  get depth(): number | undefined {
    return this.options.depth;
  }

  /** Starts loading the model, resolves when reranking can run. */
  warm(): Promise<unknown> {
    if (!this.options.load) return Promise.resolve();
    this.loaded ??= this.options.load().then(() => { this.ready = true; }, (error: unknown) => {
      this.loaded = null;
      throw error;
    });
    return this.loaded;
  }

  /** Learned cost of one query-passage pair in ms, or null before the first call. */
  get pairCostMs(): number | null {
    return this.msPerPair;
  }

  rerank(query: string, candidates: readonly RerankCandidate[]): Promise<RerankOutcome> {
    const now = this.options.now ?? (() => performance.now());
    const started = now();
    const run = this.queue.then(() => this.run(query, candidates, started, now));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async run(query: string, candidates: readonly RerankCandidate[], started: number, now: () => number): Promise<RerankOutcome> {
    const { budgetMs, chunk, minPairs } = this.options;
    const remaining = () => budgetMs - (now() - started);
    if (candidates.length === 0) return unchanged(candidates, undefined);
    if (!this.ready) {
      this.warm().catch(() => undefined);
      return unchanged(candidates, "busy");
    }
    if (remaining() <= 0) return unchanged(candidates, "busy");
    // With no learned cost yet, the first chunk measures it and the loop
    // below stops on the measured cost.
    const affordable = this.msPerPair === null ? candidates.length : Math.floor(remaining() / this.msPerPair);
    if (affordable < Math.min(minPairs, candidates.length)) {
      // Forget a slow spell gradually, so one bad estimate cannot switch
      // reranking off for good: every skip lowers it until a call runs again.
      if (this.msPerPair !== null) this.msPerPair *= 0.9;
      return unchanged(candidates, "budget");
    }
    const limit = Math.min(candidates.length, affordable);
    const scores = new Map<string, number>();
    let scored = 0;
    try {
      while (scored < limit) {
        const size = Math.min(chunk, limit - scored);
        // Stop before a chunk that the learned cost says would overrun.
        if (this.msPerPair !== null && scored > 0 && this.msPerPair * size > remaining()) break;
        const slice = candidates.slice(scored, scored + size);
        const before = now();
        const values = await this.scorer(query, slice.map((candidate) => candidate.text));
        this.learn((now() - before) / size);
        slice.forEach((candidate, index) => scores.set(candidate.id, values[index] ?? Number.NEGATIVE_INFINITY));
        scored += size;
        if (remaining() <= 0) break;
      }
    } catch {
      return unchanged(candidates, "error");
    }
    if (scored < Math.min(minPairs, candidates.length)) return unchanged(candidates, "budget");
    const head = candidates.slice(0, scored).map((candidate) => candidate.id)
      .sort((left, right) => scores.get(right)! - scores.get(left)!);
    const order = [...head, ...candidates.slice(scored).map((candidate) => candidate.id)];
    return { order, scores, scored, skipped: scored < candidates.length ? "budget" : undefined };
  }

  private learn(sample: number): void {
    // Weighted towards the past so one slow call (GC, a noisy neighbour) does
    // not switch reranking off, while a lasting slowdown still shows quickly.
    this.msPerPair = this.msPerPair === null ? sample : this.msPerPair * 0.7 + sample * 0.3;
  }
}
