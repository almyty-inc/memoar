/** What the popup shows: the account, the masks, and one line per service. */
import type { Controller } from "./controller.js";
import type { Masks } from "./core.js";
import { browserServices, type BrowserService } from "./services.js";
import type { SignInProgress } from "./store/settings.js";
import { type StateView, viewOf } from "./store/state-store.js";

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
  masks: Masks;
  services: ServiceStatus[];
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The status line, in the desktop app's words. */
export function statusLine(view: StateView, now: number): string {
  if (!view.connected) return "Off";
  if (view.paused) return "Paused";
  switch (view.health.kind) {
    case "needsSignIn":
      return "Needs sign-in";
    case "throttled": {
      const until = Date.parse(view.health.until);
      return now < until ? `The service asked to slow down. Next try at ${clock(until)}` : "Waiting for the next pass";
    }
    case "capped":
      return "Today's allowance is spent. Sync resumes tomorrow (UTC)";
    case "failed":
      return view.health.message;
    default: {
      if (view.lastSyncAt === null) return "Waiting for the first pass";
      const last = clock(Date.parse(view.lastSyncAt));
      return view.listingComplete ? `Up to date, last checked ${last}` : `Importing history, last pass ${last}`;
    }
  }
}

export function serviceStatus(service: BrowserService, view: StateView, waiting: number, now: number): ServiceStatus {
  return {
    id: service.id,
    name: service.name,
    origin: service.origin,
    signIn: service.signIn,
    verified: service.verified,
    connected: view.connected,
    paused: view.paused,
    line: statusLine(view, now),
    needsSignIn: view.connected && view.health.kind === "needsSignIn",
    conversations: view.known,
    files: view.files,
    waiting,
  };
}

export async function status(controller: Controller, now: number): Promise<Status> {
  const [session, signIn, masks] = await Promise.all([controller.session(), controller.settings.signIn(), controller.settings.masks()]);
  const counts = session ? await session.outbox.counts() : new Map<string, { waiting: number }>();
  const services = await Promise.all(browserServices().map(async (service) => {
    const view = viewOf(session ? await session.states.load(service.id) : "");
    const waiting = (counts.get(service.source)?.waiting ?? 0) + (counts.get(service.fileSource)?.waiting ?? 0);
    return serviceStatus(service, view, waiting, now);
  }));
  const account = session?.account;
  return {
    account: account ? { endpoint: account.endpoint, email: account.email, machineName: account.machineName } : null,
    signIn,
    masks,
    services,
  };
}
