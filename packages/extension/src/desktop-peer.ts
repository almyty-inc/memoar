/**
 * The desktop app on the same computer, over native messaging: an optional
 * peer, not a dependency.
 *
 * Today the desktop app registers no native messaging host, so every call
 * here answers null and the extension runs on its own: its own 400 a day per
 * service, its own masks (always applied locally before upload), and no
 * skipped fetches. Duplicates still do not reach the archive as duplicates:
 * the archive files a conversation by source and the service's native
 * conversation id, so the same chat from either client is one session.
 *
 * Once a desktop build ships the host `dev.memoar.desktop` (a manifest under
 * each browser's NativeMessagingHosts directory, or the registry on
 * Windows, naming the extension's id), the extension skips conversations the
 * desktop holds at the same stamp, counts the desktop's fetches today against
 * the shared allowance, and masks with the desktop's settings.
 *
 * Protocol, version 1, one JSON request per message:
 *   {type: "accountSync.state", version: 1, service: "<id>"}
 *     -> {version: 1, connected: bool, known: {<conversation id>: <stamp>},
 *         day: "YYYY-MM-DD" | null, fetchedToday: number}
 *   {type: "redaction", version: 1}
 *     -> {version: 1, redaction: {secrets: bool, emailAddresses: bool, homePaths: bool}}
 */
import type { RedactionConfig } from "./mask/redact.js";
import { isRecord } from "./services/http.js";

export const NATIVE_HOST = "dev.memoar.desktop";

export interface PeerService {
  connected: boolean;
  known: Map<string, string>;
  day: string | null;
  fetchedToday: number;
}

export interface DesktopPeer {
  service(id: string): Promise<PeerService | null>;
  redaction(): Promise<RedactionConfig | null>;
}

export type NativeSend = (message: object) => Promise<unknown>;

function flag(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export class NativeDesktopPeer implements DesktopPeer {
  constructor(private readonly send: NativeSend) {}

  private async ask(message: object): Promise<Record<string, unknown> | null> {
    try {
      const answer = await this.send(message);
      return isRecord(answer) && answer.version === 1 ? answer : null;
    } catch {
      // No desktop app, or one without the native host.
      return null;
    }
  }

  async service(id: string): Promise<PeerService | null> {
    const answer = await this.ask({ type: "accountSync.state", version: 1, service: id });
    if (answer === null || !flag(answer.connected) || !isRecord(answer.known)) return null;
    const known = new Map<string, string>();
    for (const [conversation, stamp] of Object.entries(answer.known)) {
      if (typeof stamp === "string") known.set(conversation, stamp);
    }
    const fetched = answer.fetchedToday;
    return {
      connected: answer.connected,
      known,
      day: typeof answer.day === "string" ? answer.day : null,
      fetchedToday: typeof fetched === "number" && fetched >= 0 ? fetched : 0,
    };
  }

  async redaction(): Promise<RedactionConfig | null> {
    const answer = await this.ask({ type: "redaction", version: 1 });
    const masks = answer?.redaction;
    if (!isRecord(masks) || !flag(masks.secrets) || !flag(masks.emailAddresses) || !flag(masks.homePaths)) return null;
    return { secrets: masks.secrets, emailAddresses: masks.emailAddresses, homePaths: masks.homePaths };
  }
}

/** Takes what the desktop holds as known, so the extension does not fetch it again. */
export function adoptPeer(known: Map<string, string>, peer: PeerService | null): number {
  if (peer === null || !peer.connected) return 0;
  let adopted = 0;
  for (const [id, stamp] of peer.known) {
    if (known.get(id) !== stamp) { known.set(id, stamp); adopted += 1; }
  }
  return adopted;
}

/** What is left of the shared daily allowance once the desktop's fetches today are counted. */
export function sharedCap(cap: number, peer: PeerService | null, today: string): number {
  if (peer === null || !peer.connected || peer.day !== today) return cap;
  return Math.max(0, cap - peer.fetchedToday);
}
