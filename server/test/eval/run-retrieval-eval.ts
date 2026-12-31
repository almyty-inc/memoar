// Multilingual retrieval evaluation and CPU benchmark for local embedders and
// rerankers. Usage, from server/:
//   MEMOAR_EVAL_MODELS=/path/to/models npx tsx test/eval/run-retrieval-eval.ts all
// Each model runs in its own child process, one inference thread, so peak RSS
// and latency belong to that model alone. Results land in MEMOAR_EVAL_OUT.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync as read, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { OnnxCrossEncoder } from "../../src/search/onnx-cross-encoder.js";
import { OnnxTextEncoder } from "../../src/search/onnx-encoder.js";
import { StaticTokenTable } from "../../src/search/static-embeddings.js";
import { EMBEDDERS, RERANKERS, type EmbedderCandidate } from "./retrieval-candidates.js";
import { cosineRank, longPassages, median, PASSAGES, percentile, QUERIES } from "./retrieval-data.js";
import { report } from "./retrieval-report.js";

const models = process.env.MEMOAR_EVAL_MODELS ?? "";
const out = process.env.MEMOAR_EVAL_OUT ?? join(import.meta.dirname, "results");
const ms = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;
// CPU time is the better single-core estimate on a shared host: wall time
// there includes waiting for a core.
const cpuMs = (since: NodeJS.CpuUsage) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };
const rssMiB =() => process.resourceUsage().maxRSS / 1024;

function diskMiB(dir: string, files: readonly string[]): number {
  const all = files.flatMap((file) => [file, file + "_data"]).filter((file) => existsSync(join(dir, file)));
  return all.reduce((sum, file) => sum + statSync(join(dir, file)).size, 0) / 2 ** 20;
}

interface Embedder {
  query(text: string): Promise<Float32Array>;
  passages(texts: readonly string[]): Promise<Float32Array[]>;
  files: readonly string[];
}

async function openEmbedder(candidate: EmbedderCandidate, dir: string): Promise<Embedder> {
  if (candidate.kind === "static") {
    const json = JSON.parse(read(join(dir, "tokenizer.json"), "utf8")) as object;
    const tokenizer = new Tokenizer(json, JSON.parse(read(join(dir, "tokenizer_config.json"), "utf8")) as object);
    const table = new StaticTokenTable(read(join(dir, "model.safetensors")), tokenizer, json);
    return {
      query: (text) => Promise.resolve(table.embed(text)),
      passages: (texts) => Promise.resolve(texts.map((text) => table.embed(text))),
      files: ["model.safetensors", "tokenizer.json", "tokenizer_config.json"],
    };
  }
  const spec = candidate.spec!;
  const encoder = await OnnxTextEncoder.load(dir, spec);
  return {
    query: async (text) => (await encoder.encode([text], spec.queryPrefix))[0]!,
    passages: (texts) => encoder.encode(texts, spec.passagePrefix),
    files: [spec.model, "tokenizer.json", "tokenizer_config.json"],
  };
}

async function embedChild(name: string): Promise<void> {
  const candidate = EMBEDDERS.find((item) => item.name === name)!;
  const dir = join(models, candidate.dir);
  let start = process.hrtime.bigint();
  const embedder = await openEmbedder(candidate, dir);
  const loadMs = ms(start);
  // Warm up, then time ~300-token passages in batches of eight.
  await embedder.passages(longPassages(2));
  const long = longPassages(24);
  start = process.hrtime.bigint();
  const cpu = process.cpuUsage();
  for (let i = 0; i < long.length; i += 8) await embedder.passages(long.slice(i, i + 8));
  const passagesPerSecond = long.length / (ms(start) / 1000);
  const passagesPerCpuSecond = long.length / (cpuMs(cpu) / 1000);
  const docs: Float32Array[] = [];
  for (let i = 0; i < PASSAGES.length; i += 8) docs.push(...await embedder.passages(PASSAGES.slice(i, i + 8).map((p) => p.text)));
  const latencies: number[] = [];
  const rankings: Record<string, string[]> = {};
  for (const query of QUERIES) {
    start = process.hrtime.bigint();
    const vector = await embedder.query(query.text);
    latencies.push(ms(start));
    rankings[query.id] = cosineRank(vector, docs, PASSAGES.map((p) => p.id)).slice(0, 30);
  }
  writeFileSync(join(out, `embed-${candidate.dir}-${candidate.spec?.model ?? "static"}.json`), JSON.stringify({
    name, license: candidate.license, source: candidate.source, loadMs, passagesPerSecond, passagesPerCpuSecond,
    queryMedianMs: median(latencies), queryP95Ms: percentile(latencies, 0.95),
    peakRssMiB: rssMiB(), diskMiB: diskMiB(dir, embedder.files), dimensions: docs[0]!.length, rankings,
  }, null, 1));
}

async function rerankChild(name: string): Promise<void> {
  const candidate = RERANKERS.find((item) => item.name === name)!;
  const dir = join(models, candidate.dir);
  let start = process.hrtime.bigint();
  const encoder = await OnnxCrossEncoder.load(dir, candidate.spec);
  const loadMs = ms(start);
  const text = new Map(PASSAGES.map((p) => [p.id, p.text]));
  // Rerank the union of the embedders' top 30, or of the embedders named in
  // MEMOAR_EVAL_RERANK_BASE (result file prefixes) to bound the run time.
  const base = (process.env.MEMOAR_EVAL_RERANK_BASE ?? "").split(",").filter(Boolean);
  const embedRuns = readdirSync(out).filter((file) => file.startsWith("embed-") && (base.length === 0 || base.some((prefix) => file.startsWith(`embed-${prefix}`)))).map((file) => JSON.parse(read(join(out, file), "utf8")) as { rankings: Record<string, string[]> });
  const scores: Record<string, Record<string, number>> = {};
  const latencies: number[] = [];
  // MEMOAR_EVAL_RERANK_QUERIES limits scoring to the first N queries, for a
  // latency-only run of a slow model. Its quality rows are then left out.
  const limit = Number(process.env.MEMOAR_EVAL_RERANK_QUERIES ?? QUERIES.length);
  for (const query of QUERIES.slice(0, limit)) {
    const ids = [...new Set(embedRuns.flatMap((run) => run.rankings[query.id] ?? []))];
    scores[query.id] = {};
    for (let i = 0; i < ids.length; i += 30) {
      const slice = ids.slice(i, i + 30);
      start = process.hrtime.bigint();
      const values = await encoder.score(query.text, slice.map((id) => text.get(id)!));
      if (slice.length === 30) latencies.push(ms(start));
      slice.forEach((id, index) => { scores[query.id]![id] = values[index]!; });
    }
  }
  const long = longPassages(30);
  const longLatencies: number[] = [];
  const longCpu: number[] = [];
  for (const query of QUERIES.slice(0, 8)) {
    start = process.hrtime.bigint();
    const cpu = process.cpuUsage();
    await encoder.score(query.text, long);
    longLatencies.push(ms(start));
    longCpu.push(cpuMs(cpu));
  }
  // The same 30 passages cut to 128-token pairs, as an excerpt rerank would.
  const shortCpu: number[] = [];
  for (const query of QUERIES.slice(0, 8)) {
    const cpu = process.cpuUsage();
    await encoder.score(query.text, long, 128);
    shortCpu.push(cpuMs(cpu));
  }
  writeFileSync(join(out, `rerank-${candidate.dir}.json`), JSON.stringify({
    name, license: candidate.license, source: candidate.source, loadMs,
    rerank30MedianMs: median(latencies), rerank30LongMedianMs: median(longLatencies), rerank30LongCpuMs: median(longCpu), rerank30ShortCpuMs: median(shortCpu),
    peakRssMiB: rssMiB(), diskMiB: diskMiB(dir, [candidate.spec.model, "tokenizer.json", "tokenizer_config.json"]), scores,
  }, null, 1));
}

function spawnChild(mode: string, name: string): void {
  console.error(`${mode} ${name}`);
  try {
    execFileSync(process.execPath, [...process.execArgv, process.argv[1]!, mode, name], { stdio: "inherit", env: process.env });
  } catch (error) {
    console.error(`${mode} ${name} failed: ${String(error)}`);
  }
}

const [mode = "all", name = ""] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const only = (process.env.MEMOAR_EVAL_ONLY ?? "").split(",").filter(Boolean);
const wanted = (candidate: { name: string; dir: string }) => only.length === 0 || only.includes(candidate.dir);
if (mode === "embed") await embedChild(name);
else if (mode === "rerank") await rerankChild(name);
else if (mode === "report") console.log(report(out));
else {
  if (mode !== "rerankers") for (const candidate of EMBEDDERS.filter(wanted)) spawnChild("embed", candidate.name);
  if (mode !== "embedders") for (const candidate of RERANKERS.filter(wanted)) spawnChild("rerank", candidate.name);
  console.log(report(out));
}
