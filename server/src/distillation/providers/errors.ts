// A provider failure, said in words a person can act on.
//
// Every provider reports errors in its own shape. The person reading the
// settings page or a failed job needs to know whether the key, the model, the
// address or the provider is at fault, and then what the provider itself said.

export class ProviderRequestError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or null when no answer arrived at all. */
    readonly status: number | null,
    /** What the provider said, as it said it. */
    readonly providerMessage: string | null,
  ) {
    super(message);
    this.name = "ProviderRequestError";
  }
}

function plainStatus(status: number): string {
  if (status === 401) return "The provider did not accept the API key";
  if (status === 403) return "The API key is not allowed to do this";
  if (status === 404) return "The provider has no such model or endpoint. Check the model id and the base URL";
  if (status === 408 || status === 504) return "The provider took too long to answer";
  if (status === 429) return "The provider is rate limiting this key, or its quota is used up";
  if (status >= 500) return "The provider failed on its side. Try again later";
  return "The provider rejected the request";
}

/** Removes the key from anything about to be shown, in case a provider echoed it. */
function scrub(text: string, secret: string | null): string {
  const trimmed = text.replace(/\s+/gu, " ").trim().slice(0, 300);
  return secret && secret.length >= 4 ? trimmed.split(secret).join("[key]") : trimmed;
}

/** Pulls the human part out of the error bodies providers send. */
export function providerMessageFrom(body: unknown): string | null {
  if (typeof body === "string") return body.trim() || null;
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const nested: unknown = Array.isArray(body) ? (body as unknown[])[0] : record.error;
  if (typeof nested === "string") return nested;
  if (typeof nested === "object" && nested !== null) {
    const inner = providerMessageFrom(nested);
    if (inner) return inner;
  }
  for (const key of ["message", "detail", "error_description"]) {
    if (typeof record[key] === "string") return record[key];
  }
  return null;
}

export function httpFailure(status: number, body: unknown, secret: string | null): ProviderRequestError {
  const said = providerMessageFrom(body);
  const cleaned = said ? scrub(said, secret) : null;
  const message = cleaned ? `${plainStatus(status)}. The provider said: ${cleaned}` : `${plainStatus(status)} (HTTP ${status}).`;
  return new ProviderRequestError(message, status, cleaned);
}

export function networkFailure(url: string, error: unknown, timeoutMs: number): ProviderRequestError {
  const origin = (() => { try { return new URL(url).origin; } catch { return url; } })();
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new ProviderRequestError(`${origin} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`, null, null);
  }
  return new ProviderRequestError(
    `Could not reach ${origin}. Check the base URL and that the service is running.`,
    null,
    error instanceof Error ? error.message : null,
  );
}

/** Any thrown value as the one sentence a person is shown. */
export function plainError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "The provider request failed for an unknown reason.";
}
