/**
 * Who this server is, in the words the MCP authorization spec uses.
 *
 * The API is its own authorization server, so the issuer and the protected
 * resource share one origin: MEMOAR_PUBLIC_URL, which the provider sign-in
 * callback already uses. The MCP endpoint answers at two paths, `/mcp` (what
 * the web app and the CLI print) and `/v1/mcp` (beside the rest of the API).
 * Both are the same resource, so a token bound to either is accepted at both.
 */

/** The OAuth scopes a connector may ask for. `mcp:use` reads, `archive:write` adds the curation tools. */
export const OAUTH_SCOPES = ["mcp:use", "archive:write"] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/**
 * Advertised by the authorization server so claude.ai and ChatGPT ask for
 * refresh tokens. Granting it changes nothing: refresh tokens are issued to
 * every client that registered the refresh_token grant.
 */
export const OFFLINE_ACCESS = "offline_access";

/** The paths the MCP endpoint is served at, the documented one first. */
export const MCP_PATHS = ["/v1/mcp", "/mcp"] as const;

/** Where Protected Resource Metadata (RFC 9728) is served: the root document and one per MCP path. */
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
export const AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server";

/** The API origin, with no trailing slash. */
export function issuer(): string {
  const configured = (process.env.MEMOAR_PUBLIC_URL ?? "http://localhost:4000").trim();
  return new URL(configured).origin;
}

/** The resource identifier (RFC 8707) for an MCP path. */
export function resourceFor(path: (typeof MCP_PATHS)[number]): string {
  return `${issuer()}${path}`;
}

/**
 * Normalizes a resource a client named, or null when it names no resource
 * this server protects. The bare origin is accepted too: it is a prefix of
 * both endpoints, and some clients send the server origin.
 */
export function acceptedResource(candidate: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.hash || parsed.search) return null;
  const path = parsed.pathname.replace(/\/+$/u, "");
  const normalized = `${parsed.origin}${path}`;
  const accepted = [issuer(), ...MCP_PATHS.map((mcpPath) => resourceFor(mcpPath))];
  return accepted.includes(normalized) ? normalized : null;
}

/** RFC 9728 metadata for one MCP path. */
export function protectedResourceMetadata(path: (typeof MCP_PATHS)[number]): Record<string, unknown> {
  return {
    resource: resourceFor(path),
    authorization_servers: [issuer()],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "memoar",
  };
}

/** RFC 8414 metadata for this authorization server. */
export function authorizationServerMetadata(): Record<string, unknown> {
  const base = `${issuer()}/v1/oauth`;
  return {
    issuer: issuer(),
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    revocation_endpoint: `${base}/revoke`,
    scopes_supported: [...OAUTH_SCOPES, OFFLINE_ACCESS],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
  };
}

/** The MCP path a request arrived on. `originalUrl` keeps `/v1/mcp` after the alias rewrites it. */
export function mcpPathOf(originalUrl: string): (typeof MCP_PATHS)[number] {
  const path = originalUrl.split("?")[0] ?? "";
  return path.startsWith("/v1/mcp") ? "/v1/mcp" : "/mcp";
}

/**
 * The WWW-Authenticate challenge for a refused MCP request (RFC 6750 and
 * RFC 9728 section 5.1). It names the metadata document for the path the
 * client used, so the resource it finds there is the URL it connected to.
 */
export function bearerChallenge(originalUrl: string, error?: "invalid_token" | "insufficient_scope"): string {
  const metadata = `${issuer()}${PROTECTED_RESOURCE_PATH}${mcpPathOf(originalUrl)}`;
  const parts = [
    ...(error ? [`error="${error}"`] : []),
    `resource_metadata="${metadata}"`,
    `scope="${OAUTH_SCOPES.join(" ")}"`,
  ];
  return `Bearer ${parts.join(", ")}`;
}
