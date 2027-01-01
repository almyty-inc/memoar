/** Fakes for the tests: a transport answering by URL, a clock that never sleeps, a sink in memory. */
import type { Request, Response, ServiceInfo, Summary, Transport } from "../src/services/types.js";
import type { Download, Sink } from "../src/sync/engine.js";
import type { Clock } from "../src/sync/pacing.js";

export type Route = (request: Request) => Response | undefined;

export function ok(body: unknown, extra: Partial<Response> = {}): Response {
  return { status: 200, body: typeof body === "string" ? body : JSON.stringify(body), retryAfter: null, contentType: null, ...extra };
}

export function status(code: number, retryAfter: number | null = null): Response {
  return { status: code, body: "", retryAfter, contentType: null };
}

export class FakeTransport implements Transport {
  readonly sent: Request[] = [];
  constructor(private readonly route: Route) {}

  send(request: Request): Promise<Response> {
    this.sent.push(request);
    const answer = this.route(request);
    if (answer === undefined) return Promise.reject(new Error(`no route for ${request.url}`));
    return Promise.resolve(answer);
  }

  paths(): string[] {
    return this.sent.map((request) => new URL(request.url).pathname + new URL(request.url).search);
  }
}

export class FakeClock implements Clock {
  slept: number[] = [];
  constructor(public at: number = Date.UTC(2027, 0, 1, 12)) {}
  now(): number {
    return this.at;
  }
  sleep(ms: number): Promise<void> {
    this.slept.push(ms);
    this.at += ms;
    return Promise.resolve();
  }
}

export class MemorySink implements Sink {
  readonly conversations = new Map<string, string>();
  readonly files: Download[] = [];
  checkpoints = 0;
  failStore = false;

  store(_service: ServiceInfo, summary: Summary, body: string): Promise<void> {
    if (this.failStore) return Promise.reject(new Error("disk full"));
    this.conversations.set(summary.id, body);
    return Promise.resolve();
  }
  storeFile(_service: ServiceInfo, download: Download): Promise<void> {
    this.files.push(download);
    return Promise.resolve();
  }
  stored(id: string): Promise<string | null> {
    return Promise.resolve(this.conversations.get(id) ?? null);
  }
  checkpoint(): Promise<void> {
    this.checkpoints += 1;
    return Promise.resolve();
  }
}

/** A ChatGPT listing of `total` conversations, newest change first, served by offset. */
export function chatgptRoute(total: number, stamp: (index: number) => number = (index) => 2000 - index, extra?: Route): Route {
  return (request) => {
    const extraAnswer = extra?.(request);
    if (extraAnswer) return extraAnswer;
    const url = new URL(request.url);
    if (url.pathname === "/backend-api/conversations") {
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, at) => ({
        id: `c${offset + at}`, update_time: stamp(offset + at), create_time: 1000 - offset - at,
      }));
      return ok({ items, total });
    }
    const id = /^\/backend-api\/conversation\/(.+)$/u.exec(url.pathname)?.[1];
    if (id) return ok({ conversation_id: id, mapping: {} });
    return undefined;
  };
}
