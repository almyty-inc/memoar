import { Inject, Injectable } from "@nestjs/common";

import { TokenService } from "../auth/tokens.js";
import { uuidV7 } from "../ids.js";
import { OAUTH_AUTHORIZATION_STORE, type OAuthAuthorizationStore } from "./authorization-store.js";
import { OAUTH_CLIENT_STORE, type OAuthClient, type OAuthClientStore } from "./client-store.js";
import { authenticateClient, type PresentedClient } from "./client-auth.js";
import { digest, opaqueToken, verifierMatches } from "./crypto.js";
import { OAUTH_GRANT_STORE, type OAuthGrant, type OAuthGrantStore } from "./grant-store.js";
import { OAuthError } from "./oauth-error.js";
import type { RevokeRequestDto, TokenRequestDto } from "./oauth.dto.js";
import { parseScopes } from "./registration.service.js";
import { acceptedResource } from "./resources.js";

/** How long an access token lives, in seconds. Short, because refreshing is cheap. */
export const ACCESS_TOKEN_LIFETIME = 3600;
/** How long a refresh token lasts unused. A connector used once a month stays connected. */
export const REFRESH_TOKEN_LIFETIME = 30 * 24 * 3600;

/** The token response (RFC 6749 section 5.1). */
export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

function invalidGrant(description: string): OAuthError {
  return new OAuthError("invalid_grant", description);
}

/**
 * The token and revocation endpoints.
 *
 * An authorization code is spent once. A replayed code revokes the grant it
 * produced, since one of the two parties holding it is not the client. Refresh
 * tokens rotate on every use, and a retired one presented again revokes the
 * grant for the same reason. Every access token is bound to the MCP resource
 * (RFC 8707) and to its grant, so revoking the app in Settings ends it.
 */
@Injectable()
export class OAuthTokenService {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(OAUTH_CLIENT_STORE) private readonly clients: OAuthClientStore,
    @Inject(OAUTH_AUTHORIZATION_STORE) private readonly authorizations: OAuthAuthorizationStore,
    @Inject(OAUTH_GRANT_STORE) private readonly grants: OAuthGrantStore,
  ) {}

  async token(body: TokenRequestDto, authorization: string | undefined): Promise<TokenResponse> {
    if (body.grant_type !== "authorization_code" && body.grant_type !== "refresh_token") {
      throw new OAuthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
    }
    const client = await authenticateClient(this.presented(body, authorization), this.clients);
    if (!client.grantTypes.includes(body.grant_type)) {
      throw new OAuthError("unauthorized_client", `This client did not register the ${body.grant_type} grant`);
    }
    return body.grant_type === "authorization_code" ? this.exchangeCode(client, body) : this.refresh(client, body);
  }

  /** RFC 7009. Answers 200 whatever the token was, so it reveals nothing about tokens it does not know. */
  async revoke(body: RevokeRequestDto, authorization: string | undefined): Promise<void> {
    const client = await authenticateClient(this.presented(body, authorization), this.clients);
    const refresh = await this.grants.findRefresh(digest(body.token));
    const grantId = refresh?.grantId ?? this.tokens.verify(body.token)?.grantId;
    if (!grantId) return;
    const grant = await this.grants.findGrant(grantId);
    if (grant && grant.clientId === client.id) await this.grants.revokeGrant(grant.id, new Date());
  }

  private async exchangeCode(client: OAuthClient, body: TokenRequestDto): Promise<TokenResponse> {
    if (!body.code || !body.code_verifier) throw new OAuthError("invalid_request", "code and code_verifier are required");
    const codeHash = digest(body.code);
    const record = await this.authorizations.findByCodeHash(codeHash);
    if (!record || record.clientId !== client.id) throw invalidGrant("Unknown authorization code");
    const now = new Date();
    if (record.status === "redeemed") {
      if (record.grantId) await this.grants.revokeGrant(record.grantId, now);
      throw invalidGrant("This authorization code was already used. The access it granted has been revoked.");
    }
    if (record.status !== "approved" || !record.codeExpiresAt || record.codeExpiresAt <= now || !record.userId || !record.tenantId) {
      throw invalidGrant("This authorization code has expired");
    }
    if (body.redirect_uri !== undefined && body.redirect_uri !== record.redirectUri) {
      throw invalidGrant("redirect_uri does not match the authorization request");
    }
    if (!verifierMatches(body.code_verifier, record.codeChallenge)) throw invalidGrant("PKCE verification failed");
    const resource = this.resource(body.resource, record.resource);
    if (!await this.authorizations.redeem(codeHash, now)) throw invalidGrant("This authorization code was already used");

    const grant: OAuthGrant = {
      id: uuidV7(), clientId: client.id, userId: record.userId, tenantId: record.tenantId,
      scopes: record.scopes, resource, createdAt: now, lastUsedAt: null, revokedAt: null,
    };
    await this.grants.insertGrant(grant);
    await this.authorizations.attachGrant(record.id, grant.id);
    return this.issue(client, grant, grant.scopes, resource, now);
  }

  private async refresh(client: OAuthClient, body: TokenRequestDto): Promise<TokenResponse> {
    if (!body.refresh_token) throw new OAuthError("invalid_request", "refresh_token is required");
    const tokenHash = digest(body.refresh_token);
    // Looked up before it is claimed, so another client presenting this token
    // cannot retire it out from under the client it belongs to.
    const found = await this.grants.findRefresh(tokenHash);
    const grant = found ? await this.grants.findGrant(found.grantId) : null;
    if (!found || !grant || grant.clientId !== client.id) throw invalidGrant("Unknown refresh token");
    const now = new Date();
    const claim = await this.grants.claimRefresh(tokenHash, now);
    if (!claim) throw invalidGrant("Unknown refresh token");
    if (!claim.claimed) {
      await this.grants.revokeGrant(grant.id, now);
      throw invalidGrant("This refresh token was already used. The access it granted has been revoked.");
    }
    if (grant.revokedAt !== null) throw invalidGrant("This app was disconnected");
    if (claim.record.expiresAt <= now) throw invalidGrant("This refresh token has expired");
    const scopes = parseScopes(body.scope, grant.scopes);
    if (!scopes || scopes.some((scope) => !grant.scopes.includes(scope))) {
      throw new OAuthError("invalid_scope", "A refresh may only narrow the scopes that were granted");
    }
    const resource = this.resource(body.resource, grant.resource);
    return this.issue(client, grant, [...new Set(["mcp:use", ...scopes])], resource, now);
  }

  private resource(requested: string | undefined, fallback: string): string {
    if (requested === undefined) return fallback;
    const resource = acceptedResource(requested);
    if (!resource) throw new OAuthError("invalid_target", "This server protects only its MCP endpoint");
    return resource;
  }

  private async issue(client: OAuthClient, grant: OAuthGrant, scopes: string[], resource: string, now: Date): Promise<TokenResponse> {
    const access = this.tokens.issue({
      sub: grant.userId, tenantId: grant.tenantId, scopes, type: "mcp", grantId: grant.id, aud: resource,
    }, ACCESS_TOKEN_LIFETIME);
    const response: TokenResponse = { access_token: access.token, token_type: "Bearer", expires_in: ACCESS_TOKEN_LIFETIME, scope: scopes.join(" ") };
    if (!client.grantTypes.includes("refresh_token")) return response;
    const refreshToken = opaqueToken();
    await this.grants.insertRefresh({
      id: uuidV7(), grantId: grant.id, tokenHash: digest(refreshToken), issuedAt: now,
      expiresAt: new Date(now.valueOf() + REFRESH_TOKEN_LIFETIME * 1000), rotatedAt: null,
    });
    return { ...response, refresh_token: refreshToken };
  }

  private presented(body: { client_id?: string; client_secret?: string }, authorization: string | undefined): PresentedClient {
    return { clientId: body.client_id, clientSecret: body.client_secret, authorization };
  }
}
