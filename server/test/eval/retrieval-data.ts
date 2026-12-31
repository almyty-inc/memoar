import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface Passage { readonly id: string; readonly lang: string; readonly text: string }
export interface Query { readonly id: string; readonly lang?: string; readonly kind: string; readonly text: string; readonly relevant: readonly string[] }

const here = join(import.meta.dirname, "retrieval");

function load<T>(file: string): T[] {
  return JSON.parse(readFileSync(join(here, file), "utf8")) as T[];
}

export const PASSAGES: readonly Passage[] = ["passages-a.json", "passages-b.json", "passages-c.json"].flatMap((file) => load<Passage>(file));
export const QUERIES: readonly Query[] = [
  ...load<Query>("queries.json").map((query) => ({ ...query, lang: query.lang ?? "en/de" })),
  ...load<Query>("queries-multi.json"),
];

/**
 * Passages of about 300 tokens for throughput: corpus text joined cyclically
 * and cut at 1300 characters, so every model sees the same input.
 */
export function longPassages(count: number): string[] {
  const all = PASSAGES.map((passage) => passage.text).join("\n\n");
  return Array.from({ length: count }, (_, index) => {
    const start = (index * 977) % (all.length - 1400);
    return all.slice(start, start + 1300);
  });
}

export interface Metrics { readonly recall10: number; readonly mrr10: number; readonly hit1: number; readonly n: number }

/** recall@10 (mean share of relevant passages in the top ten), MRR@10, hit@1. */
export function metrics(queries: readonly Query[], rankings: ReadonlyMap<string, readonly string[]>): Metrics {
  let recall = 0;
  let mrr = 0;
  let hit = 0;
  for (const query of queries) {
    const top = (rankings.get(query.id) ?? []).slice(0, 10);
    recall += query.relevant.filter((id) => top.includes(id)).length / query.relevant.length;
    const first = top.findIndex((id) => query.relevant.includes(id));
    if (first >= 0) mrr += 1 / (first + 1);
    if (first === 0) hit += 1;
  }
  const n = queries.length || 1;
  return { recall10: recall / n, mrr10: mrr / n, hit1: hit / n, n: queries.length };
}

export const GROUPS: Readonly<Record<string, (query: Query) => boolean>> = {
  all: () => true,
  "en/de": (query) => query.lang === "en/de",
  "other languages": (query) => query.lang !== "en/de",
  identifiers: (query) => query.kind === "ident",
};

export function cosineRank(query: Float32Array, docs: readonly Float32Array[], ids: readonly string[]): string[] {
  const scored = docs.map((doc, index) => {
    let dot = 0;
    for (let i = 0; i < doc.length; i++) dot += doc[i]! * query[i]!;
    return { id: ids[index]!, dot };
  });
  return scored.sort((left, right) => right.dot - left.dot || left.id.localeCompare(right.id)).map((item) => item.id);
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
}
