import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GROUPS, metrics, QUERIES } from "./retrieval-data.js";

interface EmbedRun {
  name: string; license: string; loadMs: number; passagesPerSecond: number; passagesPerCpuSecond: number; queryMedianMs: number;
  peakRssMiB: number; diskMiB: number; dimensions: number; rankings: Record<string, string[]>;
}
interface RerankRun {
  name: string; license: string; loadMs: number; rerank30MedianMs: number; rerank30LongMedianMs: number; rerank30LongCpuMs: number; rerank30ShortCpuMs?: number;
  peakRssMiB: number; diskMiB: number; scores: Record<string, Record<string, number>>;
}

const f1 = (value: number) => value.toFixed(1);
const f3 = (value: number) => value.toFixed(3);

function load<T>(dir: string, prefix: string): T[] {
  return readdirSync(dir).filter((file) => file.startsWith(prefix) && file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as T);
}

function quality(rankings: ReadonlyMap<string, readonly string[]>): string {
  return Object.values(GROUPS).map((test) => {
    const result = metrics(QUERIES.filter(test), rankings);
    return `${f3(result.recall10)} / ${f3(result.mrr10)}`;
  }).join(" | ");
}

/** Null when the reranker did not score this embedder's candidates (see MEMOAR_EVAL_RERANK_BASE). */
function reranked(embed: EmbedRun, rerank: RerankRun, depth: number): Map<string, string[]> | null {
  const result = new Map<string, string[]>();
  for (const [query, ids] of Object.entries(embed.rankings)) {
    const scores = rerank.scores[query] ?? {};
    if (ids.slice(0, depth).some((id) => scores[id] === undefined)) return null;
    const head = ids.slice(0, depth).sort((left, right) => scores[right]! - scores[left]!);
    result.set(query, [...head, ...ids.slice(depth)]);
  }
  return result;
}

/** Markdown tables of speed, footprint and recall@10 / MRR@10 per query group. */
export function report(dir: string): string {
  const embeds = load<EmbedRun>(dir, "embed-").sort((a, b) => a.name.localeCompare(b.name));
  const reranks = load<RerankRun>(dir, "rerank-").sort((a, b) => a.name.localeCompare(b.name));
  const groups = Object.keys(GROUPS).map((group) => `${group} (n=${QUERIES.filter(GROUPS[group]!).length}) R@10 / MRR`).join(" | ");
  const lines = [
    "## Embedders, one thread",
    "",
    "| model | license | dims | disk MiB | peak RSS MiB | load ms | 300-token passages/s wall | per CPU second | query ms (median) |",
    "|---|---|---|---|---|---|---|---|---|",
    ...embeds.map((run) => `| ${run.name} | ${run.license} | ${run.dimensions} | ${f1(run.diskMiB)} | ${f1(run.peakRssMiB)} | ${Math.round(run.loadMs)} | ${f1(run.passagesPerSecond)} | ${f1(run.passagesPerCpuSecond)} | ${f1(run.queryMedianMs)} |`),
    "",
    "## Retrieval quality, embedder alone",
    "",
    `| model | ${groups} |`,
    `|---|${Object.keys(GROUPS).map(() => "---").join("|")}|`,
    ...embeds.map((run) => `| ${run.name} | ${quality(new Map(Object.entries(run.rankings)))} |`),
    "",
    "## Rerankers, one thread",
    "",
    "| model | license | disk MiB | peak RSS MiB | load ms | 30 eval pairs ms (median) | 30 x 300-token pairs ms wall | CPU ms | 30 x 128-token pairs CPU ms |",
    "|---|---|---|---|---|---|---|---|---|",
    ...reranks.map((run) => `| ${run.name} | ${run.license} | ${f1(run.diskMiB)} | ${f1(run.peakRssMiB)} | ${Math.round(run.loadMs)} | ${Math.round(run.rerank30MedianMs)} | ${Math.round(run.rerank30LongMedianMs)} | ${Math.round(run.rerank30LongCpuMs)} | ${run.rerank30ShortCpuMs === undefined ? "n/a" : Math.round(run.rerank30ShortCpuMs)} |`),
    "",
    "## Retrieval quality, embedder top 30 reranked",
    "",
    `| embedder + reranker | ${groups} |`,
    `|---|${Object.keys(GROUPS).map(() => "---").join("|")}|`,
    ...embeds.flatMap((embed) => reranks.flatMap((rerank) => {
      const rankings = reranked(embed, rerank, 30);
      return rankings ? [`| ${embed.name} + ${rerank.name} | ${quality(rankings)} |`] : [];
    })),
  ];
  return lines.join("\n");
}
