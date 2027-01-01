/**
 * Signing in to memoar through the browser, the CLI's `memoar login`: the
 * OAuth 2.0 device authorization grant (RFC 8628). The archive hands out a
 * code and a page of its web app, the page opens in a tab, the person approves
 * it there, and polling answers with a session. That session registers this
 * installation as a machine and mints an API key scoped to capture, which is
 * all the extension keeps. The one-hour session is dropped.
 */
import { ArchiveApi, ArchiveError, type Fetcher } from "./api.js";

/** What the extension asks for: capture and its own machine record, nothing more. */
export const EXTENSION_SCOPES = ["archive:read", "archive:write", "ingest:write", "machines:write"] as const;
const KEY_NAME = "memoar agent";
const SLOW_DOWN_STEP = 5_000;
const TRANSPORT_FAILURES_TOLERATED = 5;

export interface Account {
  endpoint: string;
  apiKey: string;
  apiKeyId: string | null;
  machineId: string;
  machineName: string;
  email: string | null;
  /** The account on that archive: its user id, else the machine it registered. */
  owner: string;
}

/** What the extension keeps per account: the archive and the account on it. */
export function bindingOf(account: Pick<Account, "endpoint" | "owner">): string {
  return `${account.endpoint}#${account.owner}`;
}

export interface SignInHost {
  fetcher?: Fetcher;
  openTab(url: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Reports the code to compare while the person approves. */
  progress(userCode: string, verificationUri: string): Promise<void>;
}

interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export class SignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignInError";
  }
}

function parseStart(body: Record<string, unknown>): DeviceStart {
  const text = (field: string): string => {
    const value = body[field];
    if (typeof value !== "string" || value === "") throw new SignInError(`the sign-in response did not include ${field}`);
    return value;
  };
  const seconds = (field: string, fallback: number): number => {
    const value = body[field];
    return typeof value === "number" && value > 0 ? value : fallback;
  };
  return {
    deviceCode: text("deviceCode"),
    userCode: text("userCode"),
    verificationUri: text("verificationUri"),
    verificationUriComplete: text("verificationUriComplete"),
    expiresIn: seconds("expiresIn", 600) * 1000,
    // At least a second, so a mistake on the archive cannot become a busy loop.
    interval: Math.max(seconds("interval", 5), 1) * 1000,
  };
}

async function poll(api: ArchiveApi, start: DeviceStart, host: SignInHost): Promise<string> {
  const deadline = host.now() + start.expiresIn;
  let interval = start.interval;
  let failures = 0;
  while (host.now() < deadline) {
    await host.sleep(interval);
    try {
      const session = await api.json<{ accessToken?: unknown }>("POST", "/auth/device/token", { kind: "none" }, { deviceCode: start.deviceCode });
      if (typeof session.accessToken === "string" && session.accessToken !== "") return session.accessToken;
      throw new SignInError("the sign-in response did not include a session");
    } catch (error) {
      if (error instanceof SignInError) throw error;
      if (!(error instanceof ArchiveError)) {
        failures += 1;
        if (failures > TRANSPORT_FAILURES_TOLERATED) throw new SignInError("memoar could not be reached while waiting for the approval");
        continue;
      }
      failures = 0;
      if (error.status === 428) continue;
      if (error.status === 429) { interval += SLOW_DOWN_STEP; continue; }
      if (error.status === 403) throw new SignInError("The sign-in was denied in the browser");
      if (error.status === 410) throw new SignInError("The code expired before it was approved. Sign in again");
      throw new SignInError(error.message);
    }
  }
  throw new SignInError("The code expired before it was approved. Sign in again");
}

/** Signs in to the archive at `endpoint` and returns what the extension keeps. */
export async function signIn(endpoint: string, machineName: string, installationId: string, version: string, host: SignInHost): Promise<Account> {
  const api = new ArchiveApi(endpoint, host.fetcher);
  let start: DeviceStart;
  try {
    start = parseStart(await api.json<Record<string, unknown>>("POST", "/auth/device", { kind: "none" }, { clientName: machineName }));
  } catch (error) {
    if (error instanceof ArchiveError && error.status === 404) throw new SignInError("This archive does not offer browser sign-in");
    throw error;
  }
  await host.progress(start.userCode, start.verificationUri);
  await host.openTab(start.verificationUriComplete);
  const token = await poll(api, start, host);
  const session = { kind: "bearer", token } as const;
  const machine = await api.json<{ id?: unknown }>("POST", "/machines", session, {
    name: machineName, platform: "browser-extension", agentVersion: version, installationId,
  });
  if (typeof machine.id !== "string") throw new SignInError("the machine registration response did not include an id");
  const key = await api.json<{ secret?: unknown; apiKey?: { id?: unknown } }>("POST", "/auth/api-keys", session, {
    name: `${KEY_NAME} · ${machineName}`, scopes: EXTENSION_SCOPES,
  });
  if (typeof key.secret !== "string" || key.secret === "") throw new SignInError("the API key response did not include a secret");
  let email: string | null = null;
  let owner = machine.id;
  try {
    const me = await api.json<{ id?: unknown; email?: unknown }>("GET", "/auth/me", session);
    email = typeof me.email === "string" ? me.email : null;
    if (typeof me.id === "string" && me.id !== "") owner = me.id;
  } catch {
    // The machine stands for the account: it belongs to exactly one.
  }
  return {
    endpoint,
    apiKey: key.secret,
    apiKeyId: typeof key.apiKey?.id === "string" ? key.apiKey.id : null,
    machineId: machine.id,
    machineName,
    email,
    owner,
  };
}

/** Revokes the extension's key on the archive. A key that is already gone is fine. */
export async function signOut(account: Account, fetcher?: Fetcher): Promise<void> {
  if (account.apiKeyId === null) return;
  const api = new ArchiveApi(account.endpoint, fetcher);
  try {
    await api.call("DELETE", `/auth/api-keys/${account.apiKeyId}`, { kind: "apiKey", secret: account.apiKey });
  } catch (error) {
    if (!(error instanceof ArchiveError) || error.status !== 404) throw error;
  }
}
