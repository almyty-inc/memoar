/**
 * Whether the password of a credential URL is a secret.
 *
 * A password that repeats the user, is a well-known default or is a
 * placeholder is not. Nor, in most cases, is the password of a database on the
 * developer's own machine: production held thousands of findings like
 * `postgres://memoar:<pw>@127.0.0.1:55439` and `postgres://app:<pw>@postgres:5432`,
 * where the host is loopback or a compose service name. Such a URL is kept
 * only when its password looks generated, so a random password on a local box
 * is still caught.
 *
 * The capture agent holds the same checks in
 * `agent/crates/memoar-daemon/src/secret_url.rs`. Both count chars and ASCII
 * classes, and the one float, the Shannon entropy, is compared against a
 * threshold well away from what the corpus scores.
 */

/** Passwords that are a local default, not a credential worth hiding. */
const DEV_PASSWORDS = new Set([
  "password", "pass", "passwd", "pwd", "secret", "changeme", "example", "postgres", "root", "admin",
  "guest", "test", "dev", "local", "localhost", "mysql", "redis", "user", "username", "default",
]);

const URL_FRAGMENTS = ["${", "{{", "<", ">", "***", "xxxx", "...", "…", "your", "example", "placeholder"];

/** Words a person types into a local password and a generator almost never emits. */
const HUMAN_WORDS = ["pass", "pwd", "secret", "changeme", "admin", "local", "test", "dev", "demo", "root", "qwerty", "welcome"];

/** Hosts that only ever mean this machine. */
const LOOPBACK_HOSTS = new Set(["localhost", "0.0.0.0", "::1", "[::1]", "host.docker.internal"]);

/** Bits per character a generated password of 16 or more reaches. A hex string of 32 scores about 3.6. */
const MIN_ENTROPY = 3.2;
const MIN_STRONG_LENGTH = 16;
/** Two character classes are enough only for a long value, such as 32 hex digits. */
const MIN_TWO_CLASS_LENGTH = 24;

const isDigit = (c: string) => c >= "0" && c <= "9";
const isLower = (c: string) => c >= "a" && c <= "z";
const isUpper = (c: string) => c >= "A" && c <= "Z";
/** ASCII only, as Rust's `to_ascii_lowercase`, so both sides fold the same letters. */
const asciiLower = (text: string) => text.replace(/[A-Z]/gu, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** `tls-cert`, `memoar-api-tls-2024`, `db_secret_v2`: lowercase words joined by separators. */
export function isWordList(value: string): boolean {
  const parts = value.split(/[-_.]/u);
  if (parts.length < 2) return false;
  return parts.every((part) => {
    if (part.length === 0) return false;
    let index = 0;
    while (index < part.length && isLower(part[index]!)) index += 1;
    return part.length - index <= 4 && [...part.slice(index)].every(isDigit);
  });
}

/** Shannon entropy in bits per character, over code points. */
function entropy(chars: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const c of chars) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / chars.length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

/**
 * Whether the host is this machine, a compose service or a template.
 *
 * Loopback names and addresses, `0.0.0.0`, `host.docker.internal`, a name
 * without a dot (`postgres`, `db`, `redis`) and an empty host (a Unix socket)
 * count, as does a host still written as a variable.
 */
export function isLocalHost(host: string): boolean {
  const lower = asciiLower(host);
  if (lower.startsWith("$") || lower.includes("{") || lower.includes("<") || lower.includes("%")) return true;
  // An IPv6 literal: only the loopback address is local.
  if (lower.startsWith("[")) return LOOPBACK_HOSTS.has(lower);
  // The name ends where a sentence or some markup around the URL begins.
  let end = 0;
  const chars = [...lower];
  while (end < chars.length && (isLower(chars[end]!) || isDigit(chars[end]!) || "._-".includes(chars[end]!))) end += 1;
  while (end > 0 && chars[end - 1] === ".") end -= 1;
  const name = chars.slice(0, end).join("");
  if (LOOPBACK_HOSTS.has(name) || name.endsWith(".localhost")) return true;
  if (name.startsWith("127.") && [...name].every((c) => isDigit(c) || c === ".")) return true;
  return !name.includes(".");
}

/**
 * Whether a password looks generated: long, mixed, varied and free of the
 * words and names people put in a password they type.
 */
export function isGeneratedPassword(password: string, user: string | undefined): boolean {
  const chars = [...password];
  if (chars.length < MIN_STRONG_LENGTH || isWordList(password)) return false;
  const lower = asciiLower(password);
  if (HUMAN_WORDS.some((word) => lower.includes(word))) return false;
  if (user !== undefined && [...user].length >= 3 && lower.includes(asciiLower(user))) return false;
  const classes = [chars.some(isLower), chars.some(isUpper), chars.some(isDigit), chars.some((c) => !isLower(c) && !isUpper(c) && !isDigit(c))]
    .filter(Boolean).length;
  if (classes < 2 || (classes === 2 && chars.length < MIN_TWO_CLASS_LENGTH)) return false;
  return entropy(chars) >= MIN_ENTROPY;
}

/** Whether a URL password stays a finding, given the user and host beside it. */
export function urlPassword(password: string, user: string | undefined, host: string | undefined): boolean {
  const chars = [...password];
  if (chars.length < 4) return false;
  const lower = asciiLower(password);
  if (user !== undefined && lower === asciiLower(user)) return false;
  if ("$%<{*".includes(chars[0]!)) return false;
  if (URL_FRAGMENTS.some((fragment) => lower.includes(fragment))) return false;
  if (DEV_PASSWORDS.has(lower)) return false;
  if (chars.length <= 5 && chars.every(isDigit)) return false;
  return host === undefined || !isLocalHost(host) || isGeneratedPassword(password, user);
}
