/**
 * A service's sync state, as the engine writes it: the same JSON the desktop
 * app keeps in `state.json`. The extension reads only the few fields the
 * popup shows and the two switches the person sets.
 */
import type { Kv } from "./kv.js";

export type Health =
  | { kind: "ok" }
  | { kind: "needsSignIn" }
  | { kind: "throttled"; until: string }
  | { kind: "capped" }
  | { kind: "failed"; message: string };

/** The fields of the engine's state this extension reads. */
export interface StateView {
  connected: boolean;
  paused: boolean;
  health: Health;
  lastSyncAt: string | null;
  listingComplete: boolean;
  known: number;
  files: { known: number; fetched: number };
}

function record(text: string): Record<string, unknown> {
  if (text.trim() === "") return {};
  const parsed = JSON.parse(text) as unknown;
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

export function viewOf(text: string): StateView {
  const state = record(text);
  const files = typeof state.files === "object" && state.files !== null ? Object.values(state.files as Record<string, { status?: { kind?: unknown } }>) : [];
  const health = typeof state.health === "object" && state.health !== null ? (state.health as Health) : { kind: "ok" as const };
  return {
    connected: state.connected === true,
    paused: state.paused === true,
    health,
    lastSyncAt: typeof state.lastSyncAt === "string" ? state.lastSyncAt : null,
    listingComplete: state.listingComplete === true,
    known: typeof state.known === "object" && state.known !== null ? Object.keys(state.known).length : 0,
    files: { known: files.length, fetched: files.filter((file) => file.status?.kind === "fetched").length },
  };
}

export class StateStore {
  constructor(private readonly kv: Kv) {}

  private key(serviceId: string): string {
    return `state:${serviceId}`;
  }

  /** The engine's JSON, or an empty string for a service never switched on. */
  async load(serviceId: string): Promise<string> {
    return (await this.kv.get<string>(this.key(serviceId))) ?? "";
  }

  async save(serviceId: string, state: string): Promise<void> {
    await this.kv.set(this.key(serviceId), state);
  }

  /** Sets the person's switches and keeps every field the engine wrote. */
  async update(serviceId: string, change: { connected?: boolean; paused?: boolean; clearSignIn?: boolean }): Promise<void> {
    const state = record(await this.load(serviceId));
    if (change.connected !== undefined) state.connected = change.connected;
    if (change.paused !== undefined) state.paused = change.paused;
    if (change.clearSignIn && (state.health as Health | undefined)?.kind === "needsSignIn") state.health = { kind: "ok" };
    await this.save(serviceId, JSON.stringify(state));
  }

  /** Forgets everything but that the service exists: what switching it off does. */
  async reset(serviceId: string): Promise<void> {
    await this.kv.remove([this.key(serviceId)]);
  }
}
