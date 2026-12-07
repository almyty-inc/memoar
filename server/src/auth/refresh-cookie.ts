import { cookieValue, secureAttribute } from "./cookies.js";
import type { IssuedRefresh } from "./refresh-tokens.service.js";

/**
 * The cookie that carries a browser's refresh token.
 *
 * A cookie rather than a field in the response body, because the token lives
 * for weeks and the web app has no need to read it. HttpOnly keeps it out of
 * reach of any script on the page, so an injected script can take an access
 * token that dies within the hour but not the means to mint more. A body field
 * would have had to live in localStorage, where every script can read it.
 *
 * This works because the web app and the API are on one site (app.memoar.dev
 * and api.memoar.dev, or two ports of localhost), CORS names the web origins
 * explicitly with credentials allowed, and the web asks for credentials on the
 * four requests that use the cookie.
 */
export const REFRESH_COOKIE = "memoar_refresh";

/**
 * Offered on /v1/auth only: sign-in sets it, /refresh and /logout read it.
 * No other request carries it, so it is not in any other request's logs.
 */
const COOKIE_PATH = "/v1/auth";

/**
 * SameSite=Strict. The web app is same-site with the API, so its requests
 * carry the cookie, and no other site's requests do. A forged refresh from
 * another site arrives with no token at all.
 */
function attributes(): string[] {
  return [`Path=${COOKIE_PATH}`, "HttpOnly", "SameSite=Strict", ...secureAttribute()];
}

/**
 * A sign-in kept past the browser closing gets a Max-Age. One that is not gets
 * none, which makes it a session cookie the browser drops when it closes.
 */
export function refreshCookie(refresh: IssuedRefresh, now = Date.now()): string {
  const lifetime = refresh.persistent ? [`Max-Age=${Math.max(0, Math.floor((refresh.expiresAt.valueOf() - now) / 1000))}`] : [];
  return [`${REFRESH_COOKIE}=${refresh.token}`, ...attributes(), ...lifetime].join("; ");
}

export function clearedRefreshCookie(): string {
  return [`${REFRESH_COOKIE}=`, ...attributes(), "Max-Age=0"].join("; ");
}

export function refreshTokenFrom(cookieHeader: string | string[] | undefined): string | null {
  return cookieValue(cookieHeader, REFRESH_COOKIE);
}
