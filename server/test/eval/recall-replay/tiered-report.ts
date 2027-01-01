// Per-tier numbers for the scope-tier replay. Counts and rates only.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScopeTier } from "../../../src/recall/scope.js";
import { labelKey, ratio, relevantPrompts, type Labels } from "./metrics.js";
import { readLabels } from "./report.js";
import { thresholdForFireRate } from "./select.js";
import type { TieredScores } from "./tiered-phase.js";
import { SCOPE_TIERS, tieredOutcome, tierScope, type TieredOutcome } from "./tiers.js";

export interface TierSummary {
  threshold: Record<ScopeTier, number>;
  prompts: number;
  fires: number;
  precision: number;
  recall: number;
  escalated: number;
  firedByTier: Record<ScopeTier, number>;
  usefulByTier: Record<ScopeTier, number>;
  itemsByTier: Record<ScopeTier, number>;
  helpfulItemsByTier: Record<ScopeTier, number>;
  archiveStart: { prompts: number; fires: number; useful: number };
  tokensPerFire: number;
}

const zero = (): Record<ScopeTier, number> => ({ workspace: 0, related: 0, archive: 0 });

export function summarizeTiers(outcomes: readonly TieredOutcome[], labels: Labels, threshold: Record<ScopeTier, number>): TierSummary {
  const summary: TierSummary = {
    threshold, prompts: outcomes.length, fires: 0, precision: 0, recall: 0, escalated: 0, firedByTier: zero(), usefulByTier: zero(),
    itemsByTier: zero(), helpfulItemsByTier: zero(), archiveStart: { prompts: 0, fires: 0, useful: 0 }, tokensPerFire: 0,
  };
  const relevant = relevantPrompts(labels);
  let useful = 0;
  let usefulRelevant = 0;
  let tokens = 0;
  for (const outcome of outcomes) {
    if (outcome.tried.length > 1) summary.escalated += 1;
    const helpful = outcome.items.filter((item) => labels.get(labelKey(outcome.promptId, item.key)) === true);
    for (const item of outcome.items) {
      summary.itemsByTier[item.tier] += 1;
      if (labels.get(labelKey(outcome.promptId, item.key)) === true) summary.helpfulItemsByTier[item.tier] += 1;
    }
    if (outcome.start === "archive") summary.archiveStart.prompts += 1;
    if (!outcome.firedTier) continue;
    summary.fires += 1;
    summary.firedByTier[outcome.firedTier] += 1;
    tokens += outcome.items.reduce((sum, item) => sum + item.tokens, 0);
    if (outcome.start === "archive") summary.archiveStart.fires += 1;
    if (helpful.length === 0) continue;
    useful += 1;
    summary.usefulByTier[outcome.firedTier] += 1;
    if (relevant.has(outcome.promptId)) usefulRelevant += 1;
    if (outcome.start === "archive") summary.archiveStart.useful += 1;
  }
  summary.precision = ratio(useful, summary.fires);
  summary.recall = ratio(usefulRelevant, relevant.size);
  summary.tokensPerFire = ratio(tokens, summary.fires);
  return summary;
}

export async function tieredReport(out: string, labelPaths: readonly string[], rate = 0.5, step = 0.02): Promise<string> {
  const data = JSON.parse(readFileSync(join(out, "tiered-scores.json"), "utf8")) as { prompts: { id: string; start: ScopeTier }[]; scores: TieredScores };
  const labels = new Map<string, boolean>();
  for (const path of labelPaths) for (const [key, value] of readLabels(path).items) labels.set(key, value);
  const lines = [`Labels: ${labels.size} items. Prompts: ${data.prompts.length}, of them ${data.prompts.filter((prompt) => prompt.start === "archive").length} without a workspace.`, ""];
  lines.push("| decider | fires | precision | recall | escalated | fired workspace/related/archive | useful by fired tier | helpful items by tier | no-workspace prompts fired/useful | tokens/fire |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  const summaries: Record<string, TierSummary> = {};
  for (const [name, byTier] of Object.entries(data.scores)) {
    const tops = data.prompts.filter((prompt) => prompt.start === "workspace").map((prompt) => byTier.workspace[prompt.id]?.items[0]?.score ?? Number.NEGATIVE_INFINITY);
    const base = thresholdForFireRate(tops, rate);
    const scope = tierScope(base, step);
    const outcomes: TieredOutcome[] = [];
    for (const prompt of data.prompts) {
      outcomes.push(await tieredOutcome(prompt.id, prompt.start, { workspace: byTier.workspace[prompt.id], related: byTier.related[prompt.id], archive: byTier.archive[prompt.id] }, scope));
    }
    const summary = summarizeTiers(outcomes, labels, scope.minScoreByTier);
    summaries[name] = summary;
    const tiers = (values: Record<ScopeTier, number>) => SCOPE_TIERS.map((tier) => values[tier]).join("/");
    const items = SCOPE_TIERS.map((tier) => `${summary.helpfulItemsByTier[tier]}/${summary.itemsByTier[tier]}`).join(", ");
    lines.push(`| ${name} | ${summary.fires}/${summary.prompts} | ${summary.precision.toFixed(2)} | ${summary.recall.toFixed(2)} | ${summary.escalated} | ${tiers(summary.firedByTier)} | ${tiers(summary.usefulByTier)} | ${items} | ${summary.archiveStart.fires}/${summary.archiveStart.useful} of ${summary.archiveStart.prompts} | ${summary.tokensPerFire.toFixed(0)} |`);
  }
  const text = lines.join("\n");
  writeFileSync(join(out, "tiered-report.md"), text + "\n");
  writeFileSync(join(out, "tiered-report.json"), JSON.stringify(summaries, null, 2));
  return text;
}
