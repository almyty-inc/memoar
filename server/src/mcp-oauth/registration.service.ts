import { Inject, Injectable } from "@nestjs/common";

import { uuidV7 } from "../ids.js";
import { OAUTH_CLIENT_STORE, type OAuthClient, type OAuthClientStore } from "./client-store.js";
import { opaqueToken, digest } from "./crypto.js";
import { OAuthError } from "./oauth-error.js";
import type { RegisterClientDto } from "./oauth.dto.js";
import { redirectUriProblem } from "./redirect-uris.js";
import { OAUTH_SCOPES, OFFLINE_ACCESS } from "./resources.js";

const SUPPORTED_GRANTS = ["authorization_code", "refresh_token"];

/**
 * Parses a space-separated scope string against what this server grants. Null when any is unknown.
 *
 * `offline_access` is accepted and dropped: claude.ai and ChatGPT ask for it
 * to get a refresh token, and every client that registered the refresh_token
 * grant gets one anyway.
 */
export function parseScopes(scope: string | undefined, fallback: readonly string[]): string[] | null {
  const requested = [...new Set((scope ?? "").trim().split(/\s+/u))].filter((item) => item !== "" && item !== OFFLINE_ACCESS);
  if (requested.length === 0) return [...fallback];
  return requested.every((item) => (OAUTH_SCOPES as readonly string[]).includes(item)) ? requested : null;
}

/**
 * Dynamic Client Registration (RFC 7591).
 *
 * Connectors in claude.ai and ChatGPT register themselves the first time a
 * person adds memoar, so registration is open. It grants nothing: a client
 * can only ask a signed-in person for access, and the consent page shows its
 * name and where the answer goes. The endpoint is rate limited per address.
 */
@Injectable()
export class ClientRegistrationService {
  constructor(@Inject(OAUTH_CLIENT_STORE) private readonly clients: OAuthClientStore) {}

  async register(request: RegisterClientDto): Promise<Record<string, unknown>> {
    for (const uri of request.redirect_uris) {
      const problem = redirectUriProblem(uri);
      if (problem) throw new OAuthError("invalid_redirect_uri", problem);
    }
    const grantTypes = request.grant_types ?? SUPPORTED_GRANTS;
    if (!grantTypes.includes("authorization_code") || grantTypes.some((grant) => !SUPPORTED_GRANTS.includes(grant))) {
      throw new OAuthError("invalid_client_metadata", `grant_types must include authorization_code and may add refresh_token`);
    }
    const responseTypes = request.response_types ?? ["code"];
    if (responseTypes.some((type) => type !== "code")) {
      throw new OAuthError("invalid_client_metadata", "response_types may only be code");
    }
    const scopes = parseScopes(request.scope, OAUTH_SCOPES);
    if (!scopes) throw new OAuthError("invalid_client_metadata", `scope may only name: ${OAUTH_SCOPES.join(" ")}`);
    const clientUri = request.client_uri && /^https:\/\//u.test(request.client_uri) ? request.client_uri : null;

    const method = request.token_endpoint_auth_method ?? "client_secret_basic";
    const secret = method === "none" ? null : opaqueToken();
    const client: OAuthClient = {
      id: uuidV7(),
      clientId: `mcp_${opaqueToken(18)}`,
      clientSecretHash: secret ? digest(secret) : null,
      clientName: request.client_name?.trim() || "Unnamed MCP client",
      clientUri,
      redirectUris: [...request.redirect_uris],
      tokenEndpointAuthMethod: method,
      grantTypes: [...grantTypes],
      scope: scopes.join(" "),
      createdAt: new Date(),
    };
    await this.clients.insert(client);
    return {
      client_id: client.clientId,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(client.createdAt.valueOf() / 1000),
      client_name: client.clientName,
      ...(clientUri ? { client_uri: clientUri } : {}),
      redirect_uris: client.redirectUris,
      grant_types: client.grantTypes,
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: client.scope,
    };
  }
}
