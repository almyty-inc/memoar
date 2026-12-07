import type { CorsOptions } from "@nestjs/common/interfaces/external/cors-options.interface.js";
import type { NextFunction, Request, Response } from "express";

/**
 * Serves the MCP endpoint at /v1/mcp as well as /mcp.
 *
 * MCP lives outside the /v1 prefix, but the API's documented base is
 * https://api.memoar.dev/v1, so /v1/mcp is the address people paste into a
 * connector. The rewrite is exact: /v1/mcp/status and /v1/mcp/auth/handshake
 * are ordinary API routes and are left alone. `originalUrl` keeps the address
 * the client used, which the OAuth challenge reports back.
 */
export function mcpPathAlias(request: Request, _response: Response, next: NextFunction): void {
  if (request.url === "/v1/mcp" || request.url.startsWith("/v1/mcp?")) request.url = request.url.slice("/v1".length);
  next();
}

/** Routes any origin may call: discovery, registration, token, revocation and MCP itself. */
function publicOAuthPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return path.startsWith("/.well-known/oauth-")
    || path === "/v1/oauth/register"
    || path === "/v1/oauth/token"
    || path === "/v1/oauth/revoke"
    || path === "/mcp"
    || path === "/v1/mcp";
}

/**
 * CORS for the OAuth and MCP routes, and the app's own policy for the rest.
 *
 * A browser-based MCP client runs on an origin we cannot list. These routes
 * take no cookie (credentials travel in headers or the body), so allowing any
 * origin without credentials hands a page nothing it could not already send.
 * Everything else keeps failing closed to WEB_ORIGIN.
 */
export function corsFor(appOrigins: string[]) {
  return (request: Request, callback: (error: Error | null, options: CorsOptions) => void): void => {
    if (publicOAuthPath(request.originalUrl ?? request.url)) {
      callback(null, {
        origin: "*",
        credentials: false,
        exposedHeaders: ["WWW-Authenticate", "Mcp-Session-Id", "Mcp-Protocol-Version"],
        maxAge: 600,
      });
      return;
    }
    callback(null, { origin: appOrigins, credentials: true });
  };
}
