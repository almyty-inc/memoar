// Recall v0 replay over a real archive, read-only through the memoar CLI.
//
//   npx tsx test/eval/recall-replay/run-recall-replay.ts <fetch|score|report> --out <dir>
//
// Everything read from the archive and everything derived from it stays in
// --out, which must be outside the repository. The encoder is any local
// /v1/embeddings-style endpoint on this machine: MEMOAR_REPLAY_EMBED_URL and
// MEMOAR_REPLAY_EMBED_MODEL, with optional MEMOAR_REPLAY_QUERY_PREFIX and
// MEMOAR_REPLAY_PASSAGE_PREFIX. MEMOAR_REPLAY_MIN_TURNS (default 2000) picks
// the workspaces, MEMOAR_REPLAY_PROMPTS (default 80) the sample size.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EmbeddingThresholdDecider } from "../../../src/recall/deciders/embedding-threshold.js";
import { BI_ENCODER_DEFAULTS, LocalEncoderDecider } from "../../../src/recall/deciders/local-encoder.js";
import { biEncoderPairs } from "../../../src/recall/deciders/pair-scorers.js";
import { hasWorkspace } from "../../../src/recall/scope.js";
import { CHANGING_STATEMENT, OUTCOME_STATEMENTS, ROLE_STATEMENTS } from "../../../src/recall/questions.js";
import { fetchSession, listSessions, replayWorkspaces, type StoredSession } from "./archive.js";
import { poolFor, promptsOf, samplePrompts, spansOf } from "./corpus.js";
import { ReplayEmbedder } from "./embedder.js";
import { judgeCorpus } from "./judge.js";
import { writeReport } from "./report.js";
import { tieredScorePhase } from "./tiered-phase.js";
import { tieredReport } from "./tiered-report.js";
import { scorePrompt, type DeciderRun, type PromptScores } from "./score.js";
import { SHEET_HEADER, sheetRows, toCsv } from "./sheet.js";

const phase = process.argv[2];
const outIndex = process.argv.indexOf("--out");
const out = outIndex > 0 ? resolve(process.argv[outIndex + 1]!) : "";
if (!out || resolve(out).startsWith(resolve(import.meta.dirname, "../../../.."))) {
  throw new Error("--out must name a directory outside the repository");
}
mkdirSync(out, { recursive: true });
const log = (message: string): void => { process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${message}\n`); };

function loadSessions(): StoredSession[] {
  const index = JSON.parse(readFileSync(join(out, "corpus.json"), "utf8")) as { ids: string[] };
  return index.ids.map((id) => JSON.parse(readFileSync(join(out, "sessions", `${id}.json`), "utf8")) as StoredSession);
}

/**
 * MEMOAR_REPLAY_ARCHIVE=1 adds every clear session without a workspace (web
 * chats, imports), the archive tier's pool. MEMOAR_REPLAY_SHARD=i/n fetches
 * every n-th session, so n processes can fetch side by side.
 */
function fetchPhase(): void {
  const headers = listSessions();
  const workspaces = new Set(replayWorkspaces(headers, Number(process.env.MEMOAR_REPLAY_MIN_TURNS ?? 2000)));
  const archive = process.env.MEMOAR_REPLAY_ARCHIVE === "1";
  const chosen = headers.filter((session) => session.redactionStatus === "clear"
    && (workspaces.has(session.workspace) || (archive && !hasWorkspace(session.workspace))));
  const [shard = 0, shards = 1] = (process.env.MEMOAR_REPLAY_SHARD ?? "0/1").split("/").map(Number);
  log(`${workspaces.size} workspaces, ${chosen.length} sessions, ${chosen.reduce((sum, s) => sum + s.turnCount, 0)} turns`);
  chosen.forEach((header, index) => {
    if (index % shards !== shard) return;
    const stored = fetchSession(out, header);
    if (index % 50 === shard) log(`[${index + 1}/${chosen.length}] ${stored.turns.length} turns`);
  });
  writeFileSync(join(out, "corpus.json"), JSON.stringify({ ids: chosen.map((session) => session.id) }));
}

async function scorePhase(): Promise<void> {
  const sessions = loadSessions();
  const spans = sessions.flatMap(spansOf);
  const prompts = samplePrompts(sessions.flatMap(promptsOf), spans, Number(process.env.MEMOAR_REPLAY_PROMPTS ?? 80), 50);
  log(`${spans.length} spans, ${prompts.length} prompts sampled`);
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
    const corpus = await judgeCorpus(decider, sessions, spans, (_session, judged) => {
      if (judged % 5_000 < 500) log(`${name}: judged ${judged}/${spans.length}`);
    });
    log(`${name}: ${corpus.candidates} candidates, ${corpus.stale} stale, ${corpus.msPerSpan.toFixed(2)} ms per span`);
    runs.push({ name, decider, corpus, candidatesOnly });
  }
  const scores: Record<string, PromptScores[]> = {};
  for (const run of runs) {
    scores[run.name] = [];
    for (const prompt of prompts) scores[run.name]!.push(await scorePrompt(run, embedder, prompt, poolFor(prompt, spans)));
  }
  embedder.save();
  const aliases = new Map([...new Set(sessions.map((session) => session.workspace))].map((workspace, index) => [workspace, `W${index + 1}`]));
  const byId = (name: string) => new Map(scores[name]!.map((entry) => [entry.promptId, entry]));
  writeFileSync(join(out, "sheet.csv"), toCsv(SHEET_HEADER, sheetRows(prompts, aliases, byId("baseline"), byId("encoder"))));
  const corpusStats = Object.fromEntries(runs.map((run) => [run.name, {
    candidates: run.corpus.candidates, stale: run.corpus.stale, msPerSpan: run.corpus.msPerSpan,
    roles: countBy([...run.corpus.byKey.values()].map((row) => row.role)),
  }]));
  writeFileSync(join(out, "scores.json"), JSON.stringify({
    prompts: prompts.map((prompt) => ({ id: prompt.id, workspace: aliases.get(prompt.workspace) })),
    spans: spans.length, sessions: sessions.length, workspaces: aliases.size, corpus: corpusStats, scores,
  }));
  log(`wrote ${join(out, "sheet.csv")} and scores.json`);
}

function countBy(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

if (phase === "fetch") fetchPhase();
else if (phase === "score") await scorePhase();
else if (phase === "report") {
  const labels = process.env.MEMOAR_REPLAY_LABELS ?? join(out, "labels.csv");
  if (!existsSync(labels)) throw new Error(`no labels at ${labels}`);
  writeReport(out, labels);
} else if (phase === "tiered-score") await tieredScorePhase(out, loadSessions(), log);
else if (phase === "tiered-report") {
  const labels = (process.env.MEMOAR_REPLAY_LABELS ?? join(out, "labels.csv")).split(",");
  process.stdout.write(`${await tieredReport(out, labels)}\n`);
} else throw new Error("phase must be fetch, score, report, tiered-score or tiered-report");
