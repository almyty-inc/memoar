import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { DataSource } from "typeorm";
import { hasPassageIndex, type ArchiveStore } from "../../archive-store.js";
import { AppModule } from "../../app.module.js";
import { ARCHIVE_STORE } from "../../tokens.js";
import { embeddingProviderFromEnv } from "../embeddings.js";
import { backfillPassagesOnce } from "./backfill.js";

function argValue(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return typeof value === "string" && !value.startsWith("--") ? value : null;
}

/**
 * Builds and embeds the passages of every session that lacks them, then exits.
 *
 * The worker does the same on its own at start and every hour, so this is for
 * an operator who wants it done now, or who turned the worker's off with
 * `MEMOAR_PASSAGE_BACKFILL=false`. It takes the same lock as the worker, so the
 * two never run at once, and stopping it loses nothing.
 *
 *   node dist/backfill-passages.js [--tenant <tenantId>] [--batch 25]
 */
export async function runPassageBackfillCommand(): Promise<void> {
  const application = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const store = application.get<ArchiveStore>(ARCHIVE_STORE);
    const dataSource = application.get<DataSource | null>(DataSource, { strict: false });
    if (!dataSource || !hasPassageIndex(store)) {
      console.error("backfill-passages needs DATABASE_URL: only the Postgres archive has a passage index");
      process.exitCode = 2;
      return;
    }
    const tenant = argValue("tenant");
    const result = await backfillPassagesOnce(dataSource, store, embeddingProviderFromEnv(), {
      batch: Number(argValue("batch") ?? 25),
      ...(tenant ? { tenantIds: [tenant] } : {}),
      log: (line) => console.error(line),
    });
    if (!result) {
      console.error("another process is backfilling passages; try again when it is done");
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(result));
  } finally {
    await application.close();
  }
}
