// Which base URLs an account may point the server at.
//
// A base URL is an address the server will send requests to on the account's
// behalf. Left open, one account could aim it at the cloud metadata service or
// at anything else on the server's private network. Loopback and private
// addresses are therefore refused unless the operator says this server is a
// self-host where they are the account's own machine, which is what local
// Ollama and LM Studio need.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const ALLOW_PRIVATE_BASE_URLS_ENV = "MEMOAR_DISTILLATION_ALLOW_PRIVATE_BASE_URLS";

export class BaseUrlRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseUrlRefusedError";
  }
}

function ipv4Private(address: string): boolean {
  const [a = 0, b = 0] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** Whether an address is loopback, private, link-local or otherwise not the internet. */
export function isPrivateAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/gu, "").toLowerCase();
  if (isIP(bare) === 4) return ipv4Private(bare);
  if (isIP(bare) !== 6) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(bare);
  if (mapped?.[1]) return ipv4Private(mapped[1]);
  return bare === "::" || bare === "::1" || /^f[cd]/u.test(bare) || /^fe[89ab]/u.test(bare) || bare.startsWith("ff");
}

type Resolver = (hostname: string) => Promise<string[]>;

const resolveAll: Resolver = async (hostname) => (await lookup(hostname, { all: true })).map((entry) => entry.address);

/**
 * Refuses a base URL the server must not call. Resolves the name, so a public
 * hostname that points at a private address is refused as well.
 */
export async function assertBaseUrlAllowed(
  baseUrl: string,
  env: Record<string, string | undefined> = process.env,
  resolve: Resolver = resolveAll,
): Promise<void> {
  let url: URL;
  try { url = new URL(baseUrl); } catch { throw new BaseUrlRefusedError(`${baseUrl} is not a URL.`); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BaseUrlRefusedError("The base URL must start with http:// or https://.");
  if (url.username || url.password) throw new BaseUrlRefusedError("Put the API key in the key field, not in the base URL.");
  if (env[ALLOW_PRIVATE_BASE_URLS_ENV] === "true") return;
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const refusal = new BaseUrlRefusedError(
    `${url.host} is a local or private address, and this server does not call those. A self-hosted server allows them with ${ALLOW_PRIVATE_BASE_URLS_ENV}=true.`,
  );
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw refusal;
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => {
    throw new BaseUrlRefusedError(`${url.host} does not resolve. Check the base URL.`);
  });
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw refusal;
}
