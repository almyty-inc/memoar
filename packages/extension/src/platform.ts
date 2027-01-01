/**
 * The one place the two browser families differ at run time.
 *
 * Chromium browsers (Chrome, Edge, Brave, Opera, Vivaldi, Arc) and Firefox
 * both expose the promise-based WebExtension APIs used here under `chrome` in
 * Manifest V3, and Firefox also as `browser`. `ext()` picks `browser` where it
 * exists so Firefox gets its native namespace, else `chrome`.
 */

export type Ext = typeof chrome;

export function ext(scope: { browser?: unknown; chrome?: unknown } = globalThis): Ext {
  const candidate = scope.browser ?? scope.chrome;
  if (candidate === undefined) throw new Error("no WebExtension API in this context");
  return candidate as Ext;
}

export type Family = "chromium" | "firefox";

/** Which family this build runs in, from the extension's own URL scheme. */
export function family(url: string): Family {
  return url.startsWith("moz-extension:") ? "firefox" : "chromium";
}
