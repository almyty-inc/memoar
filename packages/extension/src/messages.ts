/**
 * The popup's requests to the background, and how the background answers.
 * The popup asks for host permissions itself, inside the click, because both
 * browser families only grant them during a user gesture.
 */
import { normalizeEndpoint } from "./archive/endpoint.js";
import { signIn, signOut, type SignInHost } from "./archive/sign-in.js";
import type { Controller } from "./controller.js";
import type { Masks as RedactionConfig } from "./core.js";
import { status as statusOf, type Status } from "./status.js";

export type Message =
  | { type: "status" }
  | { type: "signIn"; endpoint: string }
  | { type: "signOut" }
  | { type: "connect"; service: string }
  | { type: "disconnect"; service: string }
  | { type: "pause"; service: string; paused: boolean }
  | { type: "syncNow"; service: string }
  | { type: "setMasks"; masks: RedactionConfig };

export type Reply = { ok: true; status: Status } | { ok: false; error: string; status: Status };

export interface BackgroundHost {
  version: string;
  /** The label the archive shows for this installation, e.g. "Firefox on macOS". */
  machineName: string;
  signIn: Omit<SignInHost, "progress">;
}

function isMessage(value: unknown): value is Message {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

/** Runs the device sign-in, keeping the code to compare where the popup can read it. */
export async function runSignIn(controller: Controller, rawEndpoint: string, host: BackgroundHost): Promise<void> {
  const endpoint = normalizeEndpoint(rawEndpoint);
  const settings = controller.settings;
  await settings.setSignIn({ endpoint, userCode: null, verificationUri: null, error: null });
  try {
    const account = await signIn(endpoint, host.machineName, await settings.installationId(), host.version, {
      ...host.signIn,
      progress: (userCode, verificationUri) => settings.setSignIn({ endpoint, userCode, verificationUri, error: null }),
    });
    await controller.setAccount(account);
    await settings.setSignIn(null);
  } catch (error) {
    await settings.setSignIn({ endpoint, userCode: null, verificationUri: null, error: error instanceof Error ? error.message : String(error) });
  }
}

export async function handle(raw: unknown, controller: Controller, host: BackgroundHost): Promise<Reply> {
  try {
    if (!isMessage(raw)) throw new Error("unknown request");
    const message = raw;
    switch (message.type) {
      case "status":
        break;
      case "signIn":
        // Validated now, so a bad address is answered at once; the wait runs on.
        normalizeEndpoint(message.endpoint);
        void runSignIn(controller, message.endpoint, host);
        break;
      case "signOut": {
        // Stops what runs for this account. Its queue stays bound to it and is
        // never uploaded for anyone else.
        const account = await controller.settings.account();
        await controller.setAccount(null);
        if (account) await signOut(account, host.signIn.fetcher).catch(() => undefined);
        break;
      }
      case "connect":
        await controller.connect(message.service);
        break;
      case "disconnect":
        await controller.disconnect(message.service);
        break;
      case "pause":
        await controller.setPaused(message.service, message.paused);
        break;
      case "syncNow":
        void controller.syncNow(message.service);
        break;
      case "setMasks":
        await controller.settings.setMasks(message.masks);
        break;
    }
    return { ok: true, status: await statusOf(controller, host.signIn.now()) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), status: await statusOf(controller, host.signIn.now()) };
  }
}
