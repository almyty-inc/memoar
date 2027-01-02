/** A fake archive answering the routes the extension calls, recording every request. */
export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

/** The URL of a fetch input, whichever form it takes. */
export function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

export type Handler = (call: Call) => { status: number; body?: unknown } | undefined;

export class FakeArchive {
  readonly calls: Call[] = [];
  readonly stored = new Map<string, { source: string; sourcePath: string; bytes: Uint8Array }>();
  tokenExpiresAt = "2099-01-01T00:00:00Z";
  rejectToken = false;
  /** Runs before the answer, and may wait on other work while the request is open. */
  intercept: ((call: Call) => Promise<{ status: number; body?: unknown } | undefined>) | null = null;

  constructor(private readonly override: Handler = () => undefined) {}

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(urlOf(input));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]));
    const raw = init?.body;
    const body: unknown = raw instanceof Uint8Array ? raw : typeof raw === "string" ? JSON.parse(raw) : undefined;
    const call: Call = { method: init?.method ?? "GET", path: url.pathname.replace(/^\/v1/u, "") + url.search, headers, body };
    this.calls.push(call);
    const answer = (await this.intercept?.(call)) ?? this.override(call) ?? this.route(call);
    const text = answer.body === undefined ? null : JSON.stringify(answer.body);
    return new Response(answer.status === 204 ? null : text, { status: answer.status });
  };

  private route(call: Call): { status: number; body?: unknown } {
    const body = call.body as Record<string, unknown> | undefined;
    if (call.path === "/capabilities") return { status: 200, body: { ingest: { attachments: true, maxArtifactBytes: 1000 } } };
    if (call.path === "/auth/machine-token") {
      return this.rejectToken ? { status: 401, body: { code: "unauthorized" } } : { status: 201, body: { token: `mt-${this.calls.length}`, expiresAt: this.tokenExpiresAt } };
    }
    if (call.path === "/ingest/delta") {
      const hashes = (body?.hashes ?? []) as string[];
      return { status: 200, body: { missing: hashes.filter((hash) => !this.stored.has(hash)) } };
    }
    const put = /^\/ingest\/artifacts\/([a-f0-9]{64})$/u.exec(call.path);
    if (put?.[1]) {
      const existed = this.stored.has(put[1]);
      this.stored.set(put[1], { source: call.headers["x-memoar-source"] ?? "", sourcePath: decodeURIComponent(call.headers["x-memoar-source-path"] ?? ""), bytes: call.body as Uint8Array });
      return { status: existed ? 208 : 201 };
    }
    if (call.path === "/ingest/manifests") {
      const artifacts = (body?.artifacts ?? []) as unknown[];
      return { status: 202, body: { batchId: body?.batchId, accepted: artifacts.length, duplicate: 0, queuedAt: "2027-01-01T00:00:00Z" } };
    }
    return { status: 404, body: { code: "not_found", detail: "no such route" } };
  }
}
