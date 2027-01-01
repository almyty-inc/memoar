/**
 * Requests the engine asks for, made in the person's own signed-in session.
 *
 * With a tab on the service's origin open, the request runs inside it, the
 * way the desktop app runs it inside its web view. Without one it runs in the
 * background, which the service's host permission gives the same cookies. A
 * signed link to another origin carries no cookies and always runs in the
 * background.
 */
import type { Ext } from "../platform.js";
import { type PageAnswer, pageRequest, type PageRequestSpec } from "./page-request.js";

/** A request as the engine hands it over. */
export interface FetchRequest {
  url: string;
  method: "GET" | "POST";
  body: string | null;
  contentType: string | null;
  /** The kind of header the page computes, `unknown` for one this build cannot run. */
  headers: string | null;
  /** A form field the page appends to a POST body. */
  form: boolean;
  binary: boolean;
  anonymous: boolean;
}

export type Runner = (spec: PageRequestSpec) => Promise<PageAnswer>;

const UNSENT: PageAnswer = { status: 0, body: "", retryAfter: null, contentType: null };

export class SessionTransport {
  constructor(
    private readonly origin: string,
    private readonly inPage: Runner,
    private readonly inWorker: Runner = pageRequest,
  ) {}

  /** Answers status 0 for what no page script here can compute, as a web view that cannot reach the site would. */
  async send(request: FetchRequest): Promise<PageAnswer> {
    if (request.form || (request.headers !== null && request.headers !== "chatgpt-bearer")) return UNSENT;
    const spec: PageRequestSpec = {
      url: request.url,
      origin: this.origin,
      method: request.method,
      body: request.body,
      contentType: request.contentType,
      headers: request.headers === "chatgpt-bearer" ? "chatgpt-bearer" : null,
      binary: request.binary,
      anonymous: request.anonymous,
    };
    return spec.anonymous ? this.inWorker(spec) : this.inPage(spec);
  }
}

/** Runs a request in an open tab on `origin`, or in the background when none can take it. */
export function tabRunner(origin: string, api: Ext, inWorker: Runner = pageRequest): Runner {
  return async (spec) => {
    const tabs = await api.tabs.query({ url: `${origin}/*`, discarded: false, status: "complete" });
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      try {
        const [result] = await api.scripting.executeScript({ target: { tabId: tab.id }, func: pageRequest, args: [spec] });
        if (result?.result) return result.result;
      } catch {
        // The tab navigated or closed between the query and the script.
      }
    }
    return inWorker(spec);
  };
}
