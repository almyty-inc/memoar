// One JSON request to a provider, with its failures already in plain words.

import { httpFailure, networkFailure, ProviderRequestError } from "./errors.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface JsonRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  /** The key, so a provider that echoes it back cannot put it on screen. */
  secret: string | null;
}

export async function requestJson(fetchImpl: FetchLike, request: JsonRequest): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(request.url, {
      method: request.method ?? "GET",
      headers: { accept: "application/json", ...(request.body === undefined ? {} : { "content-type": "application/json" }), ...request.headers },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      // A base URL the account typed must not bounce the request, and its key,
      // somewhere the address check never saw.
      redirect: "error",
      signal: AbortSignal.timeout(request.timeoutMs),
    });
  } catch (error) {
    throw networkFailure(request.url, error, request.timeoutMs);
  }
  const text = await response.text().catch(() => "");
  let parsed: unknown = text;
  try { parsed = text ? JSON.parse(text) as unknown : null; } catch { /* keep the raw text */ }
  if (!response.ok) throw httpFailure(response.status, parsed, request.secret);
  if (typeof parsed !== "object" || parsed === null) {
    throw new ProviderRequestError("The provider answered with something that is not JSON. Check the base URL.", response.status, null);
  }
  return parsed;
}

/** A field of an object, or undefined, without casting at every call site. */
export function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
}

export function numberField(value: unknown, key: string): number {
  const found = field(value, key);
  return typeof found === "number" && Number.isFinite(found) ? found : 0;
}
