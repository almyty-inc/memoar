/** What the popup shows: the account, the masks, and one line per service. */
import type { RedactionConfig } from "./mask/redact.js";
import type { Service } from "./services/types.js";
import type { SignInProgress } from "./store/settings.js";
import type { SyncState } from "./sync/state.js";

export interface ServiceStatus {
  id: string;
  name: string;
  origin: string;
  signIn: string;
  verified: boolean;
  connected: boolean;
  paused: boolean;
  /** One sentence, never a response body. */
  line: string;
  needsSignIn: boolean;
  conversations: number;
  files: { known: number; fetched: number };
  waiting: number;
}

export interface Status {
  account: { endpoint: string; email: string | null; machineName: string } | null;
  signIn: SignInProgress | null;
  masks: RedactionConfig;
  masksFromDesktop: boolean;
  services: ServiceStatus[];
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The status line, in the desktop app's words. */
export function statusLine(state: SyncState, now: number): string {
  if (!state.connected) return "Off";
  if (state.paused) return "Paused";
  switch (state.health.kind) {
    case "needsSignIn":
      return "Needs sign-in";
    case "throttled":
      return now < state.health.until ? `The service asked to slow down. Next try at ${clock(state.health.until)}` : "Waiting for the next pass";
    case "capped":
      return "Today's allowance is spent. Sync resumes tomorrow (UTC)";
    case "failed":
      return state.health.message;
    default:
      if (state.lastSyncAt === null) return "Waiting for the first pass";
      return state.backfilled ? `Up to date, last checked ${clock(state.lastSyncAt)}` : `Importing history, last pass ${clock(state.lastSyncAt)}`;
  }
}

export function serviceStatus(
  service: Service, state: SyncState, counts: Map<string, { waiting: number }>, now: number,
): ServiceStatus {
  let fetched = 0;
  for (const entry of state.files.values()) if (entry.status.kind === "fetched") fetched += 1;
  const waiting = (counts.get(service.info.source)?.waiting ?? 0) + (counts.get(service.info.fileSource)?.waiting ?? 0);
  return {
    id: service.info.id,
    name: service.info.name,
    origin: service.info.origin,
    signIn: service.info.signIn,
    verified: service.info.verified,
    connected: state.connected,
    paused: state.paused,
    line: statusLine(state, now),
    needsSignIn: state.connected && state.health.kind === "needsSignIn",
    conversations: state.known.size,
    files: { known: state.files.size, fetched },
    waiting,
  };
}
