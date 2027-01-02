/**
 * The shared account sync engine, `agent/crates/memoar-account-sync`,
 * compiled to WebAssembly. The desktop app runs the same code natively.
 *
 * The background loads the packaged `core.wasm` once; the tests load it from
 * disk with `loadCore`. Everything below needs it loaded.
 */
import init, { initSync, isTextMedia as coreIsTextMedia, Pass, redact as coreRedact, scheduled as coreScheduled, services as coreServices, uploadsAllowed as coreUploadsAllowed } from "../generated/memoar_account_sync_wasm.js";

export { Pass };

export interface Masks {
  secrets: boolean;
  emailAddresses: boolean;
  homePaths: boolean;
}

export interface CoreService {
  id: string;
  name: string;
  source: string;
  fileSource: string;
  home: string;
  signIn: string;
  verified: boolean;
}

let loaded: Promise<void> | null = null;

/** Loads the packaged module once, from the extension's own URL. */
export function loadCore(source: string | URL | BufferSource): Promise<void> {
  if (typeof source !== "string" && !(source instanceof URL)) {
    initSync({ module: source });
    loaded = Promise.resolve();
  }
  loaded ??= init({ module_or_path: source }).then(() => undefined);
  return loaded;
}

export function services(): CoreService[] {
  return JSON.parse(coreServices()) as CoreService[];
}

/** Masks an artifact with the capture agent's rules. Throws for bytes that cannot be masked safely. */
export function redact(bytes: Uint8Array, masks: Masks): Uint8Array {
  return coreRedact(bytes, JSON.stringify({ secrets: masks.secrets, emailAddresses: masks.emailAddresses, homePaths: masks.homePaths }));
}

export function isTextMedia(contentType: string | null | undefined): boolean {
  return coreIsTextMedia(contentType ?? undefined);
}

/** Whether what a service queued may be uploaded: switched on and not paused. */
export function uploadsAllowed(state: string): boolean {
  return coreUploadsAllowed(state);
}

/** Whether a scheduled pass is due for this state, at `now` in epoch milliseconds. */
export function scheduled(state: string, now: number): boolean {
  return coreScheduled(state, now);
}
