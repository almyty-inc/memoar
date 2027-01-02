/** Fakes for the glue tests: a service answering by URL, and a ChatGPT account of made-up chats. */
import type { PageAnswer } from "../src/transport/page-request.js";
import type { FetchRequest } from "../src/transport/tab-transport.js";

export type Route = (request: FetchRequest) => PageAnswer | undefined;

export function ok(body: unknown, extra: Partial<PageAnswer> = {}): PageAnswer {
  return { status: 200, body: typeof body === "string" ? body : JSON.stringify(body), retryAfter: null, contentType: null, ...extra };
}

export function status(code: number, retryAfter: number | null = null): PageAnswer {
  return { status: code, body: "", retryAfter, contentType: null };
}

export class FakeService {
  readonly sent: FetchRequest[] = [];
  /** Called before each answer, to act in the middle of a pass. */
  onSend: (request: FetchRequest) => void = () => undefined;

  constructor(private readonly route: Route) {}

  send(request: FetchRequest): Promise<PageAnswer> {
    this.sent.push(request);
    this.onSend(request);
    return Promise.resolve(this.route(request) ?? status(404));
  }
}

/** A ChatGPT listing of `total` made-up conversations, newest change first. */
export function chatgptRoute(total: number, body: (id: string) => unknown = (id) => ({ conversation_id: id, mapping: {} })): Route {
  return (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/backend-api/conversations") {
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, at) => ({ id: `c${offset + at}`, update_time: 2000 - offset - at }));
      return ok({ items, total });
    }
    const id = /^\/backend-api\/conversation\/(.+)$/u.exec(url.pathname)?.[1];
    return id ? ok(body(id)) : undefined;
  };
}
