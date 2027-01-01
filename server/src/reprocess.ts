import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { DataSource } from "typeorm";
import { candidatePassFromEnv } from "./recall/candidate-pass-from-env.js";
import type { ArchiveStore, RawArtifactRecord, TenantContext } from "./archive-store.js";
import { AppModule } from "./app.module.js";
import { uuidV5 } from "./ids.js";
import { DefaultPipelineSeedFactory, FormatDetector, IngestPipeline, SecretScanner, type ObjectStorage } from "./ingest.js";
import { ParserRegistry } from "../libs/parsers/src/index.js";
import { exposedCollector, reprocessArtifacts } from "./reprocess-run.js";
import { selectForReprocess } from "./reprocess-selection.js";
import { embeddingProviderFromEnv } from "./search.js";
import { ARCHIVE_STORE, OBJECT_STORAGE } from "./tokens.js";

const USAGE = [
  "usage: reprocess --tenant <tenantId> [--user <userId>] (--machine <machineId> | --no-machine)",
  "                 [--sha256 <hash>] [--status <status>] [--merged-sessions] [--stale-parser] [--placeholder-titles] [--rescan-secrets] [--dry-run] [--progress]",
].join("\n");

function argValue(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return typeof value === "string" && !value.startsWith("--") ? value : null;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

/**
 * The artifacts the flags select. Without a machine the run acts as an upload,
 * so it may only touch sessions already filed under the upload placeholder.
 */
async function selectArtifacts(store: ArchiveStore, context: TenantContext, runMachine: string): Promise<RawArtifactRecord[]> {
  const needsSessions = flag("stale-parser") || flag("placeholder-titles") || flag("rescan-secrets");
  const sessions = needsSessions ? await store.sessionParserVersions(context) : null;
  return selectForReprocess(await store.listRawArtifacts(context), {
    sha256: argValue("sha256"),
    status: argValue("status"),
    mergedSessions: flag("merged-sessions"),
    staleParser: sessions && flag("stale-parser") ? { sessions, machineId: runMachine } : null,
    placeholderTitles: sessions && flag("placeholder-titles") ? { sessions, machineId: runMachine } : null,
    rescanSecrets: sessions && flag("rescan-secrets") ? { sessions, machineId: runMachine } : null,
  });
}

function printDryRun(tenantId: string, artifacts: readonly RawArtifactRecord[]): void {
  const selected = artifacts.map(({ sha256, status, sourcePath, capturedAt, sessionIds }) => ({ sha256, status, sourcePath, capturedAt, sessionIds }));
  // Counted per source first, because a stale-parser run on a whole
  // archive selects thousands of artifacts and the list alone says little.
  const bySource: Record<string, { artifacts: number; bytes: number }> = {};
  for (const artifact of artifacts) {
    const entry = bySource[artifact.source] ??= { artifacts: 0, bytes: 0 };
    entry.artifacts += 1;
    entry.bytes += artifact.size;
  }
  console.log(JSON.stringify({ tenantId, dryRun: true, selected: selected.length, bySource, artifacts: selected }, null, 2));
}

/**
 * Parses stored artifacts again, as the operator names them.
 *
 * The machine is required, or an explicit `--no-machine`. A parse acts for the
 * machine that uploaded the bytes: the session records it, and a format with no
 * session id of its own is identified by machine and path. Run without one,
 * every session this touched was re-attributed to the placeholder machine
 * uploads get, and on dev 96 sessions say they came from it.
 */
export async function runReprocess(): Promise<void> {
  const tenantId = argValue("tenant");
  const userId = argValue("user") ?? tenantId;
  const machineId = argValue("machine");
  if (!tenantId || !userId || (!machineId && !flag("no-machine"))) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const application = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const store = application.get<ArchiveStore>(ARCHIVE_STORE);
    const objects = application.get<ObjectStorage>(OBJECT_STORAGE);
    const embeddings = embeddingProviderFromEnv();
    // The same candidate pass as the worker: judged spans are skipped, so a
    // reprocess judges only what changed or what a new decider has not seen.
    const candidates = candidatePassFromEnv(application.get(DataSource, { strict: false }), embeddings);
    const pipeline = new IngestPipeline(store, objects, new ParserRegistry(), new FormatDetector(), new SecretScanner(), new DefaultPipelineSeedFactory(), embeddings, candidates);
    const context: TenantContext = { tenantId, userId, scopes: ["ingest:write"], authType: "machine", ...(machineId ? { machineId } : {}) };
    if (flag("dry-run")) {
      printDryRun(tenantId, await selectArtifacts(store, context, machineId ?? uuidV5(`${tenantId}:uploads`)));
      return;
    }
    // Only the digests outlive the selection: the artifact records and the
    // session map behind them are garbage before the first parse starts.
    const digests = (await selectArtifacts(store, context, machineId ?? uuidV5(`${tenantId}:uploads`))).map((artifact) => artifact.sha256);
    const progress = flag("progress");
    const results = await reprocessArtifacts(pipeline, context, digests, {
      collect: exposedCollector(),
      onProgress: progress
        ? (done, total, result) => console.error(`[${done}/${total}] ${result.sha256} ${result.status} rss=${Math.round(process.memoryUsage().rss / 2 ** 20)}MiB`)
        : undefined,
    });
    console.log(JSON.stringify({ tenantId, reprocessed: results.length, results }, null, 2));
  } finally {
    await application.close();
  }
}
