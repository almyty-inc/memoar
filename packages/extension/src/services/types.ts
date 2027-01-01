/**
 * What one chat service has to say for account sync to read it.
 *
 * The same shape as the desktop app's `account_sync/service.rs`: where to sign
 * in, how to tell a signed-in session, how to list conversations and how to
 * fetch one. Pacing, state, masking and upload are shared.
 */

/** The fixed facts about a service. Ids and sources match the desktop app. */
export interface ServiceInfo {
  /** Stable key for state and the UI: `chatgpt`, `claude`. */
  readonly id: string;
  /** The service's own name, as the desktop app shows it. */
  readonly name: string;
  /** The source the archive files its conversations under. */
  readonly source: string;
  /** The source its attachment files go up under: `<source>-file`. */
  readonly fileSource: string;
  /** The origin every request goes to, and the one a tab is looked for on. */
  readonly origin: string;
  /** Where sign-in starts when the session holds none. */
  readonly signIn: string;
  /** Whether the endpoints were checked against a real signed-in account. */
  readonly verified: boolean;
  /** The conversation id in the path of a page that shows one, if any. */
  conversationIn(path: string): string | null;
}

/** A header the page computes before a request, so a token never leaves it. */
export type HeaderKind = "chatgpt-bearer";

/** One request, made in the person's signed-in session. */
export interface Request {
  readonly url: string;
  readonly headers?: HeaderKind;
  /** Read the body as bytes, handed over base64-encoded. */
  readonly binary?: boolean;
  /** Send no cookies: a signed link on another origin. */
  readonly anonymous?: boolean;
}

/** What came back. `status` 0 means the request never left the page. */
export interface Response {
  readonly status: number;
  /** Text, or base64 for a binary request. */
  readonly body: string;
  /** `Retry-After` in seconds, when the service sent one. */
  readonly retryAfter: number | null;
  readonly contentType: string | null;
}

/** Sends requests inside the signed-in session. A fake in the tests. */
export interface Transport {
  /** Rejects only when no request could be made at all. */
  send(request: Request): Promise<Response>;
}

/** One conversation as the list names it. */
export interface Summary {
  readonly id: string;
  /** The service's own last-change stamp, compared as text. */
  readonly updated: string;
  readonly created?: string;
}

/** One page of the list, newest change first. */
export interface Page {
  readonly items: Summary[];
  /** Where the next page starts, null on the last one. */
  readonly next: string | null;
}

/** The account the list is read from: an organization id where one exists. */
export interface Account {
  readonly scope: string;
}

/** One attachment as a conversation names it. */
export interface FileRef {
  readonly id: string;
  readonly conversation: string;
  readonly name?: string;
  readonly mediaType?: string;
  readonly size?: number;
  /** A same-origin path to download from, for a service that names one. */
  readonly path?: string;
}

/** What one download came to. */
export type Fetch =
  | { kind: "fetched"; bytes: Uint8Array; contentType: string | null }
  | { kind: "not-fetched"; reason: string }
  | { kind: "retry"; pause: boolean };

/** How a service's attachments are listed and downloaded. */
export interface Files {
  attachments(conversation: string, body: unknown): FileRef[];
  downloadable(file: FileRef): boolean;
  /** Requests one download takes, each charged to the allowance. */
  readonly cost: number;
  /** Rejects only with what ends the whole pass: signed out or throttled. */
  download(transport: Transport, account: Account, file: FileRef): Promise<Fetch>;
}

/** One chat service. */
export interface Service {
  readonly info: ServiceInfo;
  /** Services with a stable full listing inventory it before fetching. */
  readonly inventoryFirst: boolean;
  readonly files: Files | null;
  account(transport: Transport): Promise<Account>;
  list(transport: Transport, account: Account, cursor: string | null): Promise<Page>;
  /** One conversation's body, exactly as the service sent it. */
  fetch(transport: Transport, account: Account, summary: Summary): Promise<string>;
}
