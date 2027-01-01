// Aggregate numbers from scored prompts and labels. Only counts, rates and
// timings leave this function: no prompt, excerpt or path is written.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheImpact, labelKey, packUseful, summarize, type Labels, type PromptOutcome, type Summary } from "./metrics.js";
import type { PromptScores } from "./score.js";
import { pack, packItem, thresholdForFireRate } from "./select.js";
import { parseCsv } from "./sheet.js";

export const FIRE_RATES = [0.25, 0.5, 0.75] as const;
export const PRIMARY_RATE = 0.5;

export interface LabelSet { items: Labels; omissionHurt: ReadonlySet<string>; source: string }

export function readLabels(path: string): LabelSet {
  const items = new Map<string, boolean>();
  const omissionHurt = new Set<string>();
  const sources = new Set<string>();
  for (const row of parseCsv(readFileSync(path, "utf8"))) {
    if (row.helpful === "1" || row.helpful === "0") items.set(labelKey(row.prompt_id!, row.item_key!), row.helpful === "1");
    if (row.omission_hurt === "1") omissionHurt.add(row.prompt_id!);
    if (row.source) sources.add(row.source);
  }
  return { items, omissionHurt, source: [...sources].join("+") || "unspecified" };
}

export function outcomesAt(scores: readonly PromptScores[], rate: number): { threshold: number; outcomes: PromptOutcome[] } {
  const threshold = thresholdForFireRate(scores.map((entry) => entry.items[0]?.score ?? Number.NEGATIVE_INFINITY), rate);
  return { threshold, outcomes: scores.map((entry) => pack(entry.promptId, entry.items.map(packItem), threshold, entry.latencyMs)) };
}

export interface DeciderReport {
  byRate: Record<string, Summary & { threshold: number }>;
  omissionHurtMissed: number;
  cache: ReturnType<typeof cacheImpact>;
  rankableMedian: number;
}

export function deciderReport(scores: readonly PromptScores[], labels: LabelSet): DeciderReport {
  const byRate: DeciderReport["byRate"] = {};
  for (const rate of FIRE_RATES) {
    const { threshold, outcomes } = outcomesAt(scores, rate);
    byRate[String(rate)] = { ...summarize(outcomes, labels.items), threshold };
  }
  const primary = outcomesAt(scores, PRIMARY_RATE).outcomes;
  const sorted = scores.map((entry) => entry.rankable).sort((a, b) => a - b);
  return {
    byRate,
    omissionHurtMissed: primary.filter((outcome) => labels.omissionHurt.has(outcome.promptId) && !packUseful(outcome, labels.items)).length,
    cache: cacheImpact(primary),
    rankableMedian: sorted[Math.floor(sorted.length / 2)] ?? 0,
  };
}

const fixed = (value: number, digits = 2): string => (Number.isFinite(value) ? value.toFixed(digits) : "n/a");

export function markdownTable(reports: Readonly<Record<string, DeciderReport>>): string {
  const lines = [
    "| decider | fire rate | fires | precision | recall | missed | tokens/fire | p50 ms | p95 ms | survives top removal | ECE | Brier |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const [name, report] of Object.entries(reports)) {
    for (const [rate, summary] of Object.entries(report.byRate)) {
      lines.push(`| ${name} | ${rate} | ${summary.fires}/${summary.prompts} | ${fixed(summary.precision)} | ${fixed(summary.recall)} | ${summary.missed} | ${fixed(summary.tokensPerFire, 0)} | ${fixed(summary.p50Ms, 1)} | ${fixed(summary.p95Ms, 1)} | ${fixed(summary.survivesTopRemoval)} | ${fixed(summary.ece)} | ${fixed(summary.brier)} |`);
    }
  }
  return lines.join("\n");
}

export function writeReport(out: string, labelsPath: string): void {
  const data = JSON.parse(readFileSync(join(out, "scores.json"), "utf8")) as {
    prompts: unknown[]; spans: number; sessions: number; workspaces: number; corpus: Record<string, unknown>; scores: Record<string, PromptScores[]>;
  };
  const labels = readLabels(labelsPath);
  const reports = Object.fromEntries(Object.entries(data.scores).map(([name, scores]) => [name, deciderReport(scores, labels)]));
  const summary = {
    labels: labels.source, labelledItems: labels.items.size, omissionHurtPrompts: labels.omissionHurt.size,
    prompts: data.prompts.length, spans: data.spans, sessions: data.sessions, workspaces: data.workspaces, corpus: data.corpus, reports,
  };
  writeFileSync(join(out, "report.json"), JSON.stringify(summary, null, 2));
  const text = [
    `Labels: ${labels.source}, ${labels.items.size} items, ${labels.omissionHurt.size} prompts where an omission hurt.`,
    `Corpus: ${data.workspaces} workspaces, ${data.sessions} sessions, ${data.spans} spans, ${data.prompts.length} prompts.`,
    "",
    markdownTable(reports),
    "",
    ...Object.entries(reports).map(([name, report]) => `${name}: omissions that hurt and were missed at fire rate ${PRIMARY_RATE}: ${report.omissionHurtMissed}; `
      + `added tokens per prompt ${fixed(report.cache.addedTokensPerPrompt, 1)}, prefix invalidations ${report.cache.prefixInvalidations}; median rankable items ${report.rankableMedian}`),
  ].join("\n");
  writeFileSync(join(out, "report.md"), text + "\n");
  process.stdout.write(text + "\n");
}
