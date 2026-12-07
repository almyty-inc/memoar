/** The value of one cookie in a Cookie header, or null when the header does not carry it. */
export function cookieValue(cookieHeader: string | string[] | undefined, name: string): string | null {
  const header = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader;
  for (const pair of header?.split(";") ?? []) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== name) continue;
    return pair.slice(separator + 1).trim() || null;
  }
  return null;
}

/**
 * Not in development, where the archive is reached over plain http and a
 * Secure cookie would never be stored.
 */
export function secureAttribute(): string[] {
  return process.env.NODE_ENV === "production" ? ["Secure"] : [];
}
