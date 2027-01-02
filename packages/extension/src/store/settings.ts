/**
 * The memoar account the extension signed in to, its installation id, and
 * the local masks. The API key is kept in extension storage only, as the CLI
 * keeps its key in its own credentials file, and is never logged.
 */
import type { Account } from "../archive/sign-in.js";
import type { Masks as RedactionConfig } from "../core.js";
import type { Kv } from "./kv.js";

const ACCOUNT = "account";
const INSTALLATION = "installationId";
const MASKS = "redaction";
const SIGN_IN = "signIn";

/**
 * Credentials are masked unless the person turns it off. Addresses and home
 * paths are off, as in a fresh desktop install, and can be switched on. The
 * masking step itself always runs on this computer before anything is queued.
 */
export const DEFAULT_MASKS: RedactionConfig = { secrets: true, emailAddresses: false, homePaths: false };

/** A sign-in in progress, for the popup to show the code to compare. */
export interface SignInProgress {
  endpoint: string;
  userCode: string | null;
  verificationUri: string | null;
  error: string | null;
}

export class Settings {
  constructor(private readonly kv: Kv) {}

  async account(): Promise<Account | null> {
    return (await this.kv.get<Account>(ACCOUNT)) ?? null;
  }

  async setAccount(account: Account | null): Promise<void> {
    if (account === null) await this.kv.remove([ACCOUNT]);
    else await this.kv.set(ACCOUNT, account);
  }

  /** A random id made once per installation, so signing in again reuses the same machine. */
  async installationId(): Promise<string> {
    const kept = await this.kv.get<string>(INSTALLATION);
    if (kept) return kept;
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const made = `ext-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    await this.kv.set(INSTALLATION, made);
    return made;
  }

  async masks(): Promise<RedactionConfig> {
    return { ...DEFAULT_MASKS, ...((await this.kv.get<RedactionConfig>(MASKS)) ?? {}) };
  }

  async setMasks(masks: RedactionConfig): Promise<void> {
    await this.kv.set(MASKS, { secrets: masks.secrets, emailAddresses: masks.emailAddresses, homePaths: masks.homePaths });
  }

  async signIn(): Promise<SignInProgress | null> {
    return (await this.kv.get<SignInProgress>(SIGN_IN)) ?? null;
  }

  async setSignIn(progress: SignInProgress | null): Promise<void> {
    if (progress === null) await this.kv.remove([SIGN_IN]);
    else await this.kv.set(SIGN_IN, progress);
  }
}
