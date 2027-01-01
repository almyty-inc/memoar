/**
 * The outbox into the archive, the capture agent's delta sync pass: ask what
 * is missing, upload that, then declare the batch in a manifest and drop what
 * the receipt acknowledged.
 *
 * Bytes the archive already holds are declared without being sent again, so a
 * conversation the desktop app uploaded with the same masks costs no upload.
 */
import { type ArchiveApi, ArchiveError, type Credential } from "./api.js";
import { uuidV7 } from "./paths.js";
import { fromBase64, type Outbox, type OutboxEntry } from "../store/outbox.js";

const BATCH_LIMIT = 32;
const BATCH_BYTES = 64 * 1024 * 1024;
const MAX_BATCHES = 64;
/** Renew a machine token this long before it expires. */
const RENEW_MARGIN = 60_000;

export interface DrainReport {
  uploaded: number;
  duplicates: number;
  failed: number;
  /** Set when the pass stopped: the archive's reason, never a body. */
  stopped: string | null;
}

export class Uploader {
  private token: { token: string; expiresAt: number | null } | null = null;

  constructor(
    private readonly api: ArchiveApi,
    private readonly apiKey: string,
    private readonly machineId: string,
    private readonly outbox: Outbox,
    private readonly clock: () => number = Date.now,
  ) {}

  private async credential(renew = false): Promise<Credential> {
    const now = this.clock();
    if (renew || this.token === null || (this.token.expiresAt !== null && this.token.expiresAt - RENEW_MARGIN <= now)) {
      this.token = await this.api.machineToken(this.apiKey, this.machineId);
    }
    return { kind: "bearer", token: this.token.token };
  }

  /** Sends one entry, renewing the machine token once when the archive refuses it. */
  private async put(entry: OutboxEntry): Promise<void> {
    const artifact = {
      sha256: entry.sha256,
      source: entry.source,
      sourcePath: entry.sourcePath,
      body: fromBase64(entry.body),
      ...(entry.contentType === undefined ? {} : { contentType: entry.contentType }),
      ...(entry.fileName === undefined ? {} : { fileName: entry.fileName }),
    };
    try {
      await this.api.put(await this.credential(), artifact);
    } catch (error) {
      if (!(error instanceof ArchiveError) || error.status !== 401) throw error;
      await this.api.put(await this.credential(true), artifact);
    }
  }

  async drain(): Promise<DrainReport> {
    const report: DrainReport = { uploaded: 0, duplicates: 0, failed: 0, stopped: null };
    try {
      for (let pass = 0; pass < MAX_BATCHES; pass += 1) {
        const batch = await this.outbox.due(this.clock(), BATCH_LIMIT, BATCH_BYTES);
        if (batch.length === 0) break;
        const stop = await this.pass(batch, report);
        if (stop !== null) { report.stopped = stop; break; }
        if (batch.length < BATCH_LIMIT) break;
      }
    } catch (error) {
      report.stopped = error instanceof Error ? error.message : String(error);
    }
    return report;
  }

  private async pass(batch: OutboxEntry[], report: DrainReport): Promise<string | null> {
    const missing = await this.api.missing(await this.credential(), this.machineId, batch.map((entry) => entry.sha256));
    const claimed: OutboxEntry[] = [];
    let stop: string | null = null;
    for (const entry of batch) {
      if (!missing.has(entry.sha256)) { claimed.push(entry); report.duplicates += 1; continue; }
      try {
        await this.put(entry);
        claimed.push(entry);
        report.uploaded += 1;
      } catch (error) {
        report.failed += 1;
        // A body the archive will never take is set aside, not retried for ever.
        const refused = error instanceof ArchiveError && (error.status === 413 || error.status === 422) ? error.message : undefined;
        await this.outbox.failed(entry, this.clock(), refused);
        if (refused === undefined) { stop = error instanceof Error ? error.message : String(error); break; }
      }
    }
    if (claimed.length === 0) return stop;
    const batchId = uuidV7(this.clock());
    const receipt = await this.api.manifest(await this.credential(), this.machineId, batchId, claimed.map((entry) => ({
      sha256: entry.sha256, size: entry.size, source: entry.source, sourcePath: entry.sourcePath, modifiedAt: entry.modifiedAt,
    })));
    if (receipt.batchId !== batchId || receipt.accepted + receipt.duplicate !== claimed.length) {
      for (const entry of claimed) await this.outbox.failed(entry, this.clock());
      return "the archive's receipt did not match the manifest";
    }
    await this.outbox.acknowledge(claimed);
    return stop;
  }
}
