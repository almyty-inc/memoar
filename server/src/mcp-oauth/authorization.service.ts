import { Inject, Injectable } from "@nestjs/common";

import type { TenantContext } from "../archive-store.js";
import { webOrigin } from "../auth/device/device.service.js";
import { uuidV7 } from "../ids.js";
import { OAUTH_AUTHORIZATION_STORE, type OAuthAuthorization, type OAuthAuthorizationStore } from "./authorization-store.js";
import { OAUTH_CLIENT_STORE, type OAuthClient, type OAuthClientStore } from "./client-store.js";
import * as problems from "./consent-problems.js";
import { digest, opaqueToken, wellFormedChallenge } from "./crypto.js";
import { OAuthError, type OAuthErrorCode } from "./oauth-error.js";
import type { AuthorizeQueryDto } from "./oauth.dto.js";
import { redirectUriRegistered } from "./redirect-uris.js";
import { parseScopes } from "./registration.service.js";
import { acceptedResource, issuer, resourceFor } from "./resources.js";

/** How long a person has to answer the consent page, in seconds. */
export const CONSENT_LIFETIME = 600;
/** How long an authorization code may wait to be exchanged, in seconds. */
export const CODE_LIFETIME = 120;

/** What the consent page shows about a pending request. */
export interface ConsentView {
  clientName: string;
  clientUri: string | null;
  /** The host the answer is sent to, so a person can tell a lookalike name from the real app. */
  redirectHost: string;
  scopes: string[];
  expiresAt: string;
}

function redirectWith(redirectUri: string, params: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * The authorization endpoint and the consent page behind it.
 *
 * `/oauth/authorize` checks the request and sends the browser to the web app's
 * consent page, which a signed-in person answers. Approving binds the request
 * to their account and produces a code, which goes back to the client's
 * registered redirect URI. PKCE with S256 is required of every client.
 */
@Injectable()
export class OAuthAuthorizationService {
  constructor(
    @Inject(OAUTH_CLIENT_STORE) private readonly clients: OAuthClientStore,
    @Inject(OAUTH_AUTHORIZATION_STORE) private readonly authorizations: OAuthAuthorizationStore,
  ) {}

  /** Where to send the browser: the consent page, or back to the client with an error. */
  async authorize(query: AuthorizeQueryDto): Promise<string> {
    const client = await this.clients.findByClientId(query.client_id);
    if (!client) throw new OAuthError("invalid_client", "Unknown client_id. Register the client first.");
    const redirectUri = this.redirectUriFor(client, query.redirect_uri);
    // From here on the redirect URI is trusted, so errors go back to the client.
    const fail = (error: OAuthErrorCode, description: string): string =>
      redirectWith(redirectUri, { error, error_description: description, state: query.state ?? null, iss: issuer() });

    if (query.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");
    if (!query.code_challenge || query.code_challenge_method !== "S256" || !wellFormedChallenge(query.code_challenge)) {
      return fail("invalid_request", "PKCE is required: send code_challenge with code_challenge_method=S256");
    }
    const requested = parseScopes(query.scope, client.scope.split(" "));
    if (!requested) return fail("invalid_scope", "Unknown scope requested");
    // mcp:use is what opens the endpoint at all, so every grant carries it.
    const scopes = [...new Set(["mcp:use", ...requested])];
    const resource = query.resource === undefined ? resourceFor("/v1/mcp") : acceptedResource(query.resource);
    if (!resource) return fail("invalid_target", "This server protects only its MCP endpoint");

    const now = new Date();
    const record: OAuthAuthorization = {
      id: uuidV7(), handle: opaqueToken(24), clientId: client.id, redirectUri, state: query.state ?? null,
      codeChallenge: query.code_challenge, scopes, resource, status: "pending",
      userId: null, tenantId: null, codeHash: null, codeExpiresAt: null, grantId: null,
      createdAt: now, expiresAt: new Date(now.valueOf() + CONSENT_LIFETIME * 1000), decidedAt: null,
    };
    await this.authorizations.insert(record);
    return `${webOrigin()}/oauth/consent?request=${encodeURIComponent(record.handle)}`;
  }

  async describe(context: TenantContext, handle: string): Promise<ConsentView> {
    const { record, client } = await this.pending(context, handle);
    return {
      clientName: client.clientName,
      clientUri: client.clientUri,
      redirectHost: new URL(record.redirectUri).host,
      scopes: record.scopes,
      expiresAt: record.expiresAt.toISOString(),
    };
  }

  /** Records the person's answer and says where to send the browser next. */
  async decide(context: TenantContext, handle: string, approve: boolean): Promise<{ redirectTo: string }> {
    const { record } = await this.pending(context, handle);
    const now = new Date();
    const owner = { userId: context.userId, tenantId: context.tenantId };
    if (!approve) {
      if (!await this.authorizations.decide(handle, { status: "denied", ...owner }, now)) throw problems.requestUsed();
      return {
        redirectTo: redirectWith(record.redirectUri, {
          error: "access_denied", error_description: "The person declined to connect this app", state: record.state, iss: issuer(),
        }),
      };
    }
    const code = opaqueToken();
    const decided = await this.authorizations.decide(handle, {
      status: "approved", ...owner, codeHash: digest(code), codeExpiresAt: new Date(now.valueOf() + CODE_LIFETIME * 1000),
    }, now);
    if (!decided) throw problems.requestUsed();
    return { redirectTo: redirectWith(record.redirectUri, { code, state: record.state, iss: issuer() }) };
  }

  private redirectUriFor(client: OAuthClient, requested: string | undefined): string {
    if (requested === undefined) {
      // OAuth 2.1 lets a client with exactly one registered URI leave it out.
      if (client.redirectUris.length === 1) return client.redirectUris[0]!;
      throw new OAuthError("invalid_request", "redirect_uri is required");
    }
    if (!redirectUriRegistered(requested, client.redirectUris)) {
      throw new OAuthError("invalid_request", "redirect_uri does not match a registered redirect URI");
    }
    return requested;
  }

  private async pending(context: TenantContext, handle: string): Promise<{ record: OAuthAuthorization; client: OAuthClient }> {
    if (context.authType !== "browser") throw problems.browserSessionRequired();
    const record = await this.authorizations.findByHandle(handle);
    if (!record) throw problems.requestUnknown();
    if (record.status !== "pending") throw problems.requestUsed();
    if (record.expiresAt <= new Date()) throw problems.requestExpired();
    const [client] = await this.clients.findByIds([record.clientId]);
    if (!client) throw problems.requestUnknown();
    return { record, client };
  }
}
