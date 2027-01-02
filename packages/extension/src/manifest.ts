/**
 * The manifest for each browser family, from one description. The build
 * writes one per package, and the tests check what differs.
 *
 * Chromium (Chrome, Edge, Brave, Opera, Vivaldi, Arc): a module service
 * worker. 120 is the oldest version with every promise-based API used here
 * and Edge, Brave, Opera and Vivaldi track it closely.
 *
 * Firefox: no service worker background, so an event page of classic
 * scripts, and a fixed add-on id. 128 is the ESR release that reads
 * `optional_host_permissions` in a Manifest V3 add-on; older releases ignore
 * it, and a self-hosted archive or a chat service could then not be granted.
 *
 * Kept free of imports so the build script can load it with Node's type
 * stripping.
 */
export type Target = "chromium" | "firefox";

export const GECKO_ID = "extension@memoar.dev";
export const FIREFOX_MIN = "128.0";
export const CHROMIUM_MIN = "120";

export function manifest(target: Target, version: string): Record<string, unknown> {
  const common = {
    manifest_version: 3,
    name: "memoar",
    short_name: "memoar",
    description: "Archive your own chat conversations in your memoar account, hosted or self-hosted, as you browse.",
    version,
    action: { default_popup: "popup.html", default_title: "memoar" },
    icons: { "16": "icons/16.png", "48": "icons/48.png", "128": "icons/128.png" },
    permissions: ["storage", "unlimitedStorage", "alarms", "scripting"],
    // The shared engine is WebAssembly. Both families want this source
    // before they compile it in an extension page or the background.
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
    host_permissions: ["https://api.memoar.dev/*"],
    optional_host_permissions: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
  };
  if (target === "chromium") {
    return { ...common, minimum_chrome_version: CHROMIUM_MIN, background: { service_worker: "background.js", type: "module" } };
  }
  return {
    ...common,
    background: { scripts: ["background.js"] },
    browser_specific_settings: { gecko: { id: GECKO_ID, strict_min_version: FIREFOX_MIN } },
  };
}
