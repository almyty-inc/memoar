/**
 * What waits for upload, already masked: the extension's offline queue.
 *
 * One entry per source path. A conversation fetched again after it changed
 * replaces the revision still waiting, as the desktop queue drops a
 * superseded revision. Entries leave once the archive acknowledged them in a
 * manifest, so nothing stays on this computer after upload.
 */
import type { Masks } from "../core.js";
import type { Kv } from "./kv.js";

const PREFIX = "outbox:";

export interface OutboxEntry {
  source: string;
  sourcePath: string;
  sha256: string;
  size: number;
  modifiedAt: string;
  /** The masked bytes, base64. */
  body: string;
  contentType?: string;
  fileName?: string;
  /** The masks the body was queued with. */
  masks: Masks;
  /** Whether masks reach this body at all: conversations and text files. */
  maskable: boolean;
  /** Failed uploads so far, and when the next try is due. */
  attempts: number;
  retryAt: number | null;
  /** Set when the archive refused it for good, so it stops being offered. */
  refused?: string;
}

export function toBase64(bytes: Uint8Array): string {
  let raw = "";
  for (let at = 0; at < bytes.length; at += 32768) raw += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(raw);
}

export function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) bytes[at] = raw.charCodeAt(at);
  return bytes;
}

export class Outbox {
  constructor(private readonly kv: Kv) {}

  private key(source: string, sourcePath: string): string {
    return `${PREFIX}${source}\n${sourcePath}`;
  }

  async put(entry: Omit<OutboxEntry, "attempts" | "retryAt">): Promise<void> {
    await this.kv.set(this.key(entry.source, entry.sourcePath), { ...entry, attempts: 0, retryAt: null });
  }

  async all(): Promise<OutboxEntry[]> {
    const keys = (await this.kv.keys(PREFIX)).sort();
    const entries = await Promise.all(keys.map((key) => this.kv.get<OutboxEntry>(key)));
    return entries.filter((entry): entry is OutboxEntry => entry !== undefined);
  }

  /** What may be offered now, oldest path first, bounded by count and bytes. */
  async due(now: number, limit: number, maxBytes: number, allowed: (entry: OutboxEntry) => boolean = () => true): Promise<OutboxEntry[]> {
    const batch: OutboxEntry[] = [];
    let bytes = 0;
    for (const entry of await this.all()) {
      if (entry.refused !== undefined || (entry.retryAt !== null && entry.retryAt > now) || !allowed(entry)) continue;
      // Always admit the first, so one large artifact still makes progress.
      if (batch.length > 0 && bytes + entry.size > maxBytes) break;
      batch.push(entry);
      bytes += entry.size;
      if (batch.length >= limit) break;
    }
    return batch;
  }

  /** The entry at this path, if it still holds these exact bytes. */
  private async current(entry: OutboxEntry): Promise<OutboxEntry | undefined> {
    const found = await this.kv.get<OutboxEntry>(this.key(entry.source, entry.sourcePath));
    return found?.sha256 === entry.sha256 ? found : undefined;
  }

  /** Replaces an entry with a new revision of the same path, kept as it was tried so far. */
  async replace(entry: OutboxEntry): Promise<void> {
    await this.kv.set(this.key(entry.source, entry.sourcePath), entry);
  }

  /** Drops an entry that must not be uploaded. */
  async drop(entry: OutboxEntry): Promise<void> {
    await this.kv.remove([this.key(entry.source, entry.sourcePath)]);
  }

  /** Drops what the archive acknowledged, unless a newer revision replaced it meanwhile. */
  async acknowledge(entries: OutboxEntry[]): Promise<void> {
    const gone: string[] = [];
    for (const entry of entries) if (await this.current(entry)) gone.push(this.key(entry.source, entry.sourcePath));
    await this.kv.remove(gone);
  }

  /** Records a failed try: an exponential wait from a minute, up to a day. */
  async failed(entry: OutboxEntry, now: number, refused?: string): Promise<void> {
    const found = await this.current(entry);
    if (!found) return;
    const attempts = found.attempts + 1;
    const wait = Math.min(60_000 * 2 ** (attempts - 1), 86_400_000);
    const next: OutboxEntry = { ...found, attempts, retryAt: now + wait };
    if (refused !== undefined) next.refused = refused;
    await this.kv.set(this.key(entry.source, entry.sourcePath), next);
  }

  async counts(): Promise<Map<string, { waiting: number; refused: number }>> {
    const counts = new Map<string, { waiting: number; refused: number }>();
    for (const entry of await this.all()) {
      const count = counts.get(entry.source) ?? { waiting: 0, refused: 0 };
      if (entry.refused === undefined) count.waiting += 1;
      else count.refused += 1;
      counts.set(entry.source, count);
    }
    return counts;
  }
}
