/** Where the person's memoar lives: the hosted archive, or a self-hosted one. */

export const HOSTED_ENDPOINT = "https://api.memoar.dev/v1";

export class EndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EndpointError";
  }
}

function loopback(host: string): boolean {
  return host === "localhost" || host.startsWith("127.") || host === "[::1]";
}

/**
 * The archive URL as sign-in stores it, like the CLI's `validated_endpoint`:
 * trimmed, without a trailing slash, with `/v1` when only a host was given.
 * Plain http is accepted only for this computer.
 */
export function normalizeEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  if (trimmed === "") return HOSTED_ENDPOINT;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new EndpointError(`${trimmed} is not a URL. It looks like https://memoar.example.com`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url.hostname))) {
    throw new EndpointError("The address must start with https://, or http:// for this computer");
  }
  if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    throw new EndpointError("The address must not carry a query, a fragment or a password");
  }
  const path = url.pathname.replace(/\/+$/u, "");
  return `${url.origin}${path === "" ? "/v1" : path}`;
}

/** The host permission an archive needs, asked for when a self-hosted one is chosen. */
export function endpointPattern(endpoint: string): string {
  const url = new URL(endpoint);
  return `${url.protocol}//${url.hostname}/*`;
}

/** Whether this is the hosted archive, whose host permission the manifest already holds. */
export function isHosted(endpoint: string): boolean {
  return endpoint === HOSTED_ENDPOINT;
}
