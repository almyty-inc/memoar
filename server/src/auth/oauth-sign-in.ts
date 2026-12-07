import { UnauthorizedException } from "@nestjs/common";
import type { DataSource } from "typeorm";

import { resolveOAuthAccount, type DevAccount } from "./oauth-accounts.js";
import { callbackUrl, exchangeCodeForProfile, isOAuthProvider, providerCredentials } from "./oauth-provider.js";
import type { IssuedRefresh, RefreshTokenService } from "./refresh-tokens.service.js";
import type { TokenService } from "./tokens.js";

/**
 * Where to send the browser, and the nonce that browser must keep.
 *
 * The nonce is the caller's to store, as a cookie, in the controller. It is the
 * only thing distinguishing this browser's sign-in from a state anybody could
 * have obtained from the same public endpoint.
 */
export function beginOAuthSignIn(tokens: TokenService, provider: string, staySignedIn: boolean): { url: string; stateNonce: string } {
  const normalized = provider.toLowerCase();
  if (!isOAuthProvider(normalized)) throw new UnauthorizedException("Unsupported OAuth provider");
  const { clientId } = providerCredentials(normalized);
  const authorize = normalized === "github" ? "https://github.com/login/oauth/authorize" : "https://accounts.google.com/o/oauth2/v2/auth";
  const { state, nonce } = tokens.issueOAuthState(normalized, staySignedIn);
  const url = new URL(authorize);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", callbackUrl(normalized));
  url.searchParams.set("scope", normalized === "github" ? "read:user user:email" : "openid email profile");
  url.searchParams.set("state", state);
  if (normalized === "google") url.searchParams.set("response_type", "code");
  return { url: url.toString(), stateNonce: nonce };
}

export interface OAuthSignInDeps {
  tokens: TokenService;
  refreshTokens: RefreshTokenService;
  dataSource: DataSource | null;
  devUsers: Map<string, DevAccount>;
}

/**
 * Turns a provider callback into a session on this archive.
 *
 * Two things this used to get wrong, both of which handed out an account the
 * operator had not agreed to:
 *
 * The signup gate was never consulted, so a closed archive that happened to
 * have GITHUB_CLIENT_ID set let anybody with a GitHub account in, fully
 * scoped, while /auth/register correctly refused them.
 *
 * And the tenant was the user's own id rather than the tenant on their
 * identity, so the same person arriving by password and by provider got two
 * tenants and, the second time, an empty archive. No identity row was written
 * at all, which is also why looking a colleague up by email to add them to a
 * team could never find anybody who had only ever signed in with a provider.
 *
 * The state was also checked without any reference to the browser presenting
 * it, so a signed, unexpired state obtained from the public begin endpoint
 * finished a sign-in in anybody's browser: see oauth-state-cookie.ts. The
 * nonce that browser is holding decides, and it is checked before the code is
 * exchanged, so a forged callback costs the provider nothing.
 *
 * The access token travels in the redirect's fragment. The refresh token is
 * returned to the controller, which sets it as a cookie on the same redirect.
 */
export async function completeOAuthSignIn(
  deps: OAuthSignInDeps,
  provider: string,
  code: string,
  state: string,
  stateNonce: string | null,
): Promise<{ url: string; refresh: IssuedRefresh }> {
  const normalized = provider.toLowerCase();
  if (!isOAuthProvider(normalized) || !deps.tokens.verifyOAuthState(state, normalized, stateNonce)) {
    throw new UnauthorizedException("Invalid OAuth state");
  }
  const profile = await exchangeCodeForProfile(normalized, code);
  const user = await resolveOAuthAccount(deps.dataSource, deps.devUsers, profile);
  const granted = await deps.refreshTokens.start({ userId: user.id, tenantId: user.tenantId }, deps.tokens.oauthStateStaysSignedIn(state));
  const returnUrl = new URL(process.env.WEB_ORIGIN?.split(",")[0] ?? "http://localhost:3000/oauth/callback");
  returnUrl.hash = new URLSearchParams({ access_token: granted.accessToken, expires_at: granted.expiresAt }).toString();
  return { url: returnUrl.toString(), refresh: granted.refresh };
}
