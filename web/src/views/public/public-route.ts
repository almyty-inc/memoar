/** The slug of a public page address, `/s/<slug>`, or null for any other address. */
export function publicSlug(pathname: string): string | null {
  const match = /^\/s\/([^/]+)\/?$/u.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}
