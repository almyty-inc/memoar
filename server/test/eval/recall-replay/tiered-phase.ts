// The replay with scope tiers: scores every tier's pool for every prompt,
// writes a blind sheet of the items not yet labelled, and reports per tier.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EmbeddingThresholdDecider } from "../../../src/recall/deciders/embedding-threshold.js";
import { BI_ENCODER_DEFAULTS, LocalEncoderDecider } from "../../../src/recall/deciders/local-encoder.js";
import { biEncoderPairs } from "../../../src/recall/deciders/pair-scorers.js";
import { CHANGING_STATEMENT, OUTCOME_STATEMENTS, ROLE_STATEMENTS } from "../../../src/recall/questions.js";
import { startTier, type ScopeTier } from "../../../src/recall/scope.js";
import type { StoredSession } from "./archive.js";
import { promptsOf, spansOf, type ReplayPrompt } from "./corpus.js";
import { ReplayEmbedder } from "./embedder.js";
import { judgeCorpus } from "./judge.js";
import { labelKey } from "./metrics.js";
import { readLabels } from "./report.js";
import { scorePrompt, type DeciderRun, type PromptScores } from "./score.js";
import { SHEET_TOP, toCsv } from "./sheet.js";
import { poolsByTier, SCOPE_TIERS, tieredSample } from "./tiers.js";

export type TieredScores = Record<string, Record<ScopeTier, Record<string, PromptScores>>>;

const BLIND_HEADER = ["prompt_id", "item_key", "prompt", "what_happened_next", "citation", "age_days", "item_excerpt", "helpful", "omission_hurt", "note"];

export async function tieredScorePhase(out: string, sessions: readonly StoredSession[], log: (message: string) => void): Promise<void> {
  const spans = sessions.flatMap(spansOf);
  const keepPath = process.env.MEMOAR_REPLAY_KEEP ?? "";
  const keep = new Set(existsSync(keepPath) ? (JSON.parse(readFileSync(keepPath, "utf8")) as { prompts: { id: string }[] }).prompts.map((prompt) => prompt.id) : []);
  const prompts = tieredSample(sessions.flatMap(promptsOf), spans, keep, Number(process.env.MEMOAR_REPLAY_ARCHIVE_PROMPTS ?? 30), 50);
  log(`${spans.length} spans, ${prompts.length} prompts (${keep.size} kept)`);
  const embedder = new ReplayEmbedder({
    url: process.env.MEMOAR_REPLAY_EMBED_URL ?? "", model: process.env.MEMOAR_REPLAY_EMBED_MODEL ?? "",
    queryPrefix: process.env.MEMOAR_REPLAY_QUERY_PREFIX ?? "", passagePrefix: process.env.MEMOAR_REPLAY_PASSAGE_PREFIX ?? "",
  }, out);
  const statements = [...Object.values(ROLE_STATEMENTS), ...Object.values(OUTCOME_STATEMENTS), CHANGING_STATEMENT];
  await embedder.warm([...statements, ...spans.map((span) => span.text)], 64, (done, total) => {
    if (done % 2048 < 64 || done === total) log(`embedded ${done}/${total}`);
    if (done % 8192 < 64) embedder.save();
  });
  embedder.save();
  const revision = `replay:${process.env.MEMOAR_REPLAY_EMBED_MODEL ?? ""}`;
  const runs: DeciderRun[] = [];
  for (const [name, decider, candidatesOnly] of [
    ["baseline", new EmbeddingThresholdDecider(embedder, revision), false],
    ["encoder", new LocalEncoderDecider(biEncoderPairs(embedder, revision), BI_ENCODER_DEFAULTS), true],
  ] as const) {
    const corpus = await judgeCorpus(decider, sessions, spans);
    log(`${name}: ${corpus.candidates} candidates, ${corpus.stale} stale`);
    runs.push({ name, decider, corpus, candidatesOnly });
  }
  const scores: TieredScores = {};
  for (const run of runs) scores[run.name] = { workspace: {}, related: {}, archive: {} };
  for (const prompt of prompts) {
    const pools = poolsByTier(prompt, spans);
    for (const run of runs) {
      for (const tier of SCOPE_TIERS) {
        if (pools[tier].length > 0) scores[run.name]![tier][prompt.id] = await scorePrompt(run, embedder, prompt, pools[tier]);
      }
    }
  }
  embedder.save();
  writeFileSync(join(out, "tiered-scores.json"), JSON.stringify({
    prompts: prompts.map((prompt) => ({ id: prompt.id, start: startTier(prompt.workspace) })), spans: spans.length, sessions: sessions.length, scores,
  }));
  writeBlindSheet(out, prompts, scores, log);
}

/** Rows for every tier's top items, leaving out those an earlier sheet already labelled. */
function writeBlindSheet(out: string, prompts: readonly ReplayPrompt[], scores: TieredScores, log: (message: string) => void): void {
  const priorPath = process.env.MEMOAR_REPLAY_PRIOR_LABELS ?? "";
  const prior = existsSync(priorPath) ? readLabels(priorPath).items : new Map<string, boolean>();
  const rows: (string | number)[][] = [];
  for (const prompt of prompts) {
    const seen = new Set<string>();
    for (const byTier of Object.values(scores)) {
      for (const tier of SCOPE_TIERS) {
        for (const item of byTier[tier][prompt.id]?.items.slice(0, SHEET_TOP) ?? []) {
          if (seen.has(item.key) || prior.has(labelKey(prompt.id, item.key))) continue;
          seen.add(item.key);
          rows.push([prompt.id, item.key, prompt.text.slice(0, 900), prompt.after, `${item.sessionId.slice(0, 8)} turns ${item.turnStart}-${item.turnEnd}`,
            Math.round((Date.parse(prompt.at) - Date.parse(item.writtenAt)) / 86_400_000), item.excerpt, "", "", ""]);
        }
      }
    }
  }
  writeFileSync(join(out, "sheet-new.csv"), toCsv(BLIND_HEADER, rows));
  log(`wrote sheet-new.csv with ${rows.length} rows to label`);
}
