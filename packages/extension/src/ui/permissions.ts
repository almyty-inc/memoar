/**
 * Host permissions, asked for from the popup.
 *
 * Firefox grants a permission only when `permissions.request` is called
 * synchronously inside the click handler, before any `await`. Chromium is
 * more lenient, but the same order works in both, so `request` must be the
 * first thing a handler calls.
 */
import { endpointPattern, normalizeEndpoint } from "../archive/endpoint.js";
import type { Ext } from "../platform.js";

/**
 * The origins switching a service on, or signing in to an archive, needs.
 * The hosted archive is asked for too: Chromium granted it at install and
 * answers at once, Firefox may hold Manifest V3 host permissions back until
 * the person grants them.
 */
export function originsFor(action: { origin?: string; endpoint?: string }): string[] {
  if (action.origin) return [`${action.origin}/*`];
  if (action.endpoint !== undefined) return [endpointPattern(normalizeEndpoint(action.endpoint))];
  return [];
}

/** Asks for `origins`, resolving true when nothing was needed or all were granted. */
export function request(api: Pick<Ext, "permissions">, origins: string[]): Promise<boolean> {
  if (origins.length === 0) return Promise.resolve(true);
  return api.permissions.request({ origins });
}
