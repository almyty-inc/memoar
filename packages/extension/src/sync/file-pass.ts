/**
 * The file part of a pass, the desktop app's `file_pass.rs` and `files.rs`.
 *
 * A stored conversation's attachments are listed into the state by the
 * service's own file id. Downloads run after the pass's conversations through
 * the same paced transport, and each request spends one credit of the same
 * allowance, so files never add requests beyond the daily limit.
 */
import { SyncError } from "../services/http.js";
import type { Account, Service, Transport } from "../services/types.js";
import type { Sink } from "./engine.js";
import type { Budget } from "./pacing.js";
import type { FileStatus, SyncState } from "./state.js";

/** The largest file kept. A larger one is recorded as not fetched. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TRIES = 5;
const HOUR = 3_600_000;
const NO_COPY = "the service names no copy to download";
/** The attachment rules of this build, as the desktop app numbers them. */
const FILE_RULES = 1;

export interface Leftover {
  account: Account;
  budget: Budget;
}

export function isDue(status: FileStatus, now: number): boolean {
  return status.kind === "pending" || (status.kind === "failed" && now >= status.retryAt);
}

/** The status after one more failed try: an hour's wait, doubled each try, then given up. */
export function retried(status: FileStatus, now: number): FileStatus {
  const tries = status.kind === "failed" ? status.tries + 1 : 1;
  if (tries >= MAX_TRIES) return { kind: "notFetched", reason: `failed ${tries} times` };
  return { kind: "failed", tries, retryAt: now + HOUR * 2 ** (tries - 1) };
}

const SIGNATURES: [number[], string][] = [
  [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "image/png"],
  [[0xff, 0xd8, 0xff], "image/jpeg"],
  [[0x47, 0x49, 0x46, 0x38, 0x37, 0x61], "image/gif"],
  [[0x47, 0x49, 0x46, 0x38, 0x39, 0x61], "image/gif"],
  [[0x25, 0x50, 0x44, 0x46, 0x2d], "application/pdf"],
];

function startsWith(bytes: Uint8Array, prefix: number[], at = 0): boolean {
  return bytes.length >= at + prefix.length && prefix.every((byte, index) => bytes[at + index] === byte);
}

/** The media type the first bytes declare, for the common formats. */
export function sniffed(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return SIGNATURES.find(([signature]) => startsWith(bytes, signature))?.[1];
}

/** The answered type unless generic, then the listed one, then the one the bytes show. */
export function mediaType(answered: string | null, listed: string | undefined, bytes: Uint8Array): string | null {
  const generic = (value: string): boolean => {
    const lower = value.trim().toLowerCase();
    return lower === "" || lower.startsWith("application/octet-stream") || lower.startsWith("multipart/");
  };
  if (answered !== null && !generic(answered)) return answered;
  if (listed !== undefined && !generic(listed)) return listed;
  const sniff = sniffed(bytes);
  if (sniff !== undefined) return sniff;
  if (answered !== null && !answered.trim().startsWith("multipart/")) return answered;
  return answered === null ? null : "application/octet-stream";
}

/** Lists the attachments of one stored conversation into the state. */
export function registerFiles(service: Service, state: SyncState, id: string, body: string): void {
  const files = service.files;
  if (files === null) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return;
  }
  for (const file of files.attachments(id, parsed)) {
    const downloadable = files.downloadable(file);
    const status: FileStatus = downloadable ? { kind: "pending" } : { kind: "notFetched", reason: NO_COPY };
    const entry = state.files.get(file.id);
    if (entry === undefined) state.files.set(file.id, { file, status });
    // Newer rules found a copy for a file an older build could not fetch.
    else if (downloadable && entry.status.kind === "notFetched" && entry.status.reason === NO_COPY) {
      state.files.set(file.id, { file, status });
    }
  }
}

/** Lists the attachments of conversations stored before files were, once per rules version. */
async function index(service: Service, state: SyncState, sink: Sink): Promise<void> {
  if (state.filesIndexed && state.filesRules >= FILE_RULES) return;
  for (const id of [...state.known.keys()].sort()) {
    const body = await sink.stored(id);
    if (body !== null) registerFiles(service, state, id, body);
  }
  state.filesIndexed = true;
  state.filesRules = FILE_RULES;
}

async function set(state: SyncState, sink: Sink, id: string, status: FileStatus): Promise<void> {
  const entry = state.files.get(id);
  if (entry) entry.status = status;
  await sink.checkpoint(state);
}

const tooLarge = (): FileStatus => ({ kind: "notFetched", reason: `larger than ${MAX_FILE_BYTES / (1024 * 1024)} MiB` });

/** Downloads due files within the leftover credits, and returns how many were kept. */
export async function downloadFiles(
  service: Service, transport: Transport, state: SyncState, sink: Sink, left: Leftover, now: number,
): Promise<number> {
  const files = service.files;
  if (files === null) return 0;
  await index(service, state, sink);
  const { account, budget } = left;
  const cost = Math.max(files.cost, 1);
  const due = [...state.files.entries()].filter(([, entry]) => isDue(entry.status, now)).map(([id]) => id).sort();
  const preferred = state.preferredFile;
  state.preferredFile = null;
  if (preferred !== null && due.includes(preferred)) due.unshift(...due.splice(due.indexOf(preferred), 1));
  let kept = 0;
  for (const id of due) {
    const entry = state.files.get(id);
    if (entry === undefined) continue;
    if (entry.file.size !== undefined && entry.file.size > MAX_FILE_BYTES) { await set(state, sink, id, tooLarge()); continue; }
    if (budget.count < cost) break;
    // Charge the attempt, whatever it comes to.
    budget.count -= cost;
    budget.slot += budget.period * cost;
    state.nextSlot = budget.slot;
    state.fetchedToday += cost;
    let status: FileStatus;
    try {
      const fetch = await files.download(transport, account, entry.file);
      if (fetch.kind === "retry") {
        await set(state, sink, id, retried(entry.status, now));
        if (fetch.pause) break;
        continue;
      }
      if (fetch.kind === "not-fetched") status = { kind: "notFetched", reason: fetch.reason };
      else if (fetch.bytes.length > MAX_FILE_BYTES) status = tooLarge();
      else {
        const contentType = mediaType(fetch.contentType, entry.file.mediaType, fetch.bytes);
        try {
          await sink.storeFile(service.info, { file: entry.file, bytes: fetch.bytes, contentType });
        } catch (error) {
          throw SyncError.store(error instanceof Error ? error.message : String(error));
        }
        kept += 1;
        status = { kind: "fetched" };
      }
    } catch (error) {
      if (!(error instanceof SyncError) || !error.skipsOne) { await sink.checkpoint(state); throw error; }
      status = retried(entry.status, now);
    }
    await set(state, sink, id, status);
  }
  return kept;
}
