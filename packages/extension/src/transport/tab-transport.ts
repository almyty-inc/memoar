/**
 * Requests made in the person's own signed-in session for one service.
 *
 * With a tab on the service's origin open, the request runs inside it, the
 * way the desktop app runs it inside its web view. Without one it runs in the
 * service worker, which the service's host permission gives the same cookies.
 * A signed link to another origin carries no cookies and always runs in the
 * worker.
 */
import type { Ext } from "../platform.js";
import type { Request, Response, Transport } from "../services/types.js";
import { type PageAnswer, pageRequest, type PageRequestSpec } from "./page-request.js";

export type Runner = (spec: PageRequestSpec) => Promise<PageAnswer>;

export class SessionTransport implements Transport {
  constructor(
    private readonly origin: string,
    private readonly inPage: Runner,
    private readonly inWorker: Runner = pageRequest,
  ) {}

  async send(request: Request): Promise<Response> {
    const spec: PageRequestSpec = {
      url: request.url,
      origin: this.origin,
      headers: request.headers ?? null,
      binary: request.binary === true,
      anonymous: request.anonymous === true,
    };
    const answer = spec.anonymous ? await this.inWorker(spec) : await this.inPage(spec);
    return { status: answer.status, body: answer.body, retryAfter: answer.retryAfter, contentType: answer.contentType };
  }
}

/** Runs a request in an open tab on `origin`, or in the worker when none can take it. */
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
