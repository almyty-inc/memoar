const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Why a redirect URI may not be registered, or null when it may.
 *
 * HTTPS anywhere, or plain HTTP to a loopback address for a client running on
 * the person's own machine. Nothing else: a code sent over plain HTTP to a
 * remote host can be read on the way, and a custom scheme can be claimed by
 * any app on the device.
 */
export function redirectUriProblem(uri: string): string | null {
  const url = parse(uri);
  if (!url) return `Not an absolute URI: ${uri}`;
  if (url.hash) return `A redirect URI may not carry a fragment: ${uri}`;
  if (url.username || url.password) return `A redirect URI may not carry credentials: ${uri}`;
  if (url.protocol === "https:" || isLoopback(url)) return null;
  return `A redirect URI must use https, or http to localhost: ${uri}`;
}

/**
 * Whether a requested redirect URI is one the client registered.
 *
 * Exact string match, except that a loopback URI may use any port (RFC 8252
 * section 7.3 and OAuth 2.1), because a native client picks a free port when
 * it starts listening.
 */
export function redirectUriRegistered(requested: string, registered: readonly string[]): boolean {
  if (registered.includes(requested)) return true;
  const url = parse(requested);
  if (!url || !isLoopback(url)) return false;
  return registered.some((candidate) => {
    const known = parse(candidate);
    if (!known || !isLoopback(known)) return false;
    return known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search;
  });
}
