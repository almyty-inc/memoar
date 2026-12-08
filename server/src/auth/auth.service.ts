import { ConflictException, Inject, Injectable, Optional, UnauthorizedException } from "@nestjs/common";

import { DataSource, IsNull } from "typeorm";

import type { ArchiveStore, TenantContext } from "../archive-store.js";

import { bootstrapAccount, PASSWORD_SCOPES, registrationClosed, signupOpen } from "../bootstrap-account.js";

import { AuthIdentityEntity, UserEntity } from "../entities.js";

import { uuidV7 } from "../ids.js";

import { OAUTH_GRANT_STORE, type OAuthGrantStore } from "../mcp-oauth/grant-store.js";

import { ARCHIVE_STORE } from "../tokens.js";

import { hashSecret, TokenService, verifySecret } from "./tokens.js";

import { CredentialsService } from "./credentials.service.js";

import type { DevAccount } from "./oauth-accounts.js";

import { BrowserSessionService } from "./browser-sessions.js";

import { beginOAuthSignIn, completeOAuthSignIn } from "./oauth-sign-in.js";

import { RefreshTokenService, type BrowserGrant, type IssuedRefresh } from "./refresh-tokens.service.js";

import { sessionTokenLive } from "./token-liveness.js";

import { changeAccountPassword, hasPasswordIdentity } from "./password-change.js";

import type { TokenClaims } from "./types.js";

/** The contract's User: who is signed in, and whether they have a password to change. */
export type SignedInUser = { id: string; email: string; displayName: string; hasPassword: boolean };
export type AuthSession = { accessToken: string; expiresAt: string; user: SignedInUser };
/** A new sign-in: the contract's AuthSession, and the refresh token that goes in a cookie beside it. */
export type SignIn = AuthSession & { refresh: IssuedRefresh };

@Injectable()
export class AuthService {
  private readonly devUsers = new Map<string, DevAccount>();

  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(DataSource) private readonly dataSource: DataSource | null,
    @Inject(ARCHIVE_STORE) private readonly store: ArchiveStore,
    @Inject(BrowserSessionService) private readonly sessions: BrowserSessionService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(RefreshTokenService) private readonly refreshTokens: RefreshTokenService,
    // Connected apps (mcp-oauth). Absent where a test builds this by hand, and
    // then no OAuth token counts.
    @Optional() @Inject(OAUTH_GRANT_STORE) private readonly oauthGrants: OAuthGrantStore | null = null,
  ) {
    // Without a database there is nowhere to keep accounts, so the one the
    // operator named in the environment lives in memory for as long as the
    // process does. Absent those variables nobody can sign in, which is the
    // right answer for a server with no store behind it.
    const account = bootstrapAccount();
    if (!dataSource && account) {
      this.devUsers.set(account.email, {
        id: account.userId,
        tenantId: account.tenantId,
        email: account.email,
        passwordHash: hashSecret(account.password),
        displayName: account.displayName,
      });
    }
  }

  async login(email: string, password: string, staySignedIn = false): Promise<SignIn> {
    const normalizedEmail = email.trim().toLowerCase();
    let user: DevAccount | null = null;
    if (this.dataSource) {
      const identity = await this.dataSource.getRepository(AuthIdentityEntity).findOneBy({ kind: "password", lookupKey: normalizedEmail, revokedAt: IsNull() });
      const row = identity ? await this.dataSource.getRepository(UserEntity).findOneBy({ id: identity.userId }) : null;
      if (identity && row) user = { id: row.id, email: row.email, displayName: row.displayName, tenantId: identity.tenantId, passwordHash: identity.secretHash };
    } else user = this.devUsers.get(normalizedEmail) ?? null;
    if (!user || !verifySecret(password, user.passwordHash)) throw new UnauthorizedException("Invalid credentials");
    return this.signIn({ id: user.id, email: user.email, displayName: user.displayName, hasPassword: true }, user.tenantId, staySignedIn);
  }

  /**
   * An access token, the first refresh token of a new sign-in, and who it is.
   * The refresh token is the controller's to put in a cookie and never in a body.
   */
  private async signIn(user: SignedInUser, tenantId: string, staySignedIn: boolean): Promise<SignIn> {
    const granted = await this.refreshTokens.start({ userId: user.id, tenantId }, staySignedIn);
    return { accessToken: granted.accessToken, expiresAt: granted.expiresAt, user, refresh: granted.refresh };
  }

  /** See refresh-tokens.service.ts. Null when the sign-in behind the token has ended. */
  refresh(refreshToken: string): Promise<BrowserGrant | null> {
    return this.refreshTokens.rotate(refreshToken, (claims) => this.sessionLive(claims));
  }

  /**
   * What this deployment accepts, so the client offers only what works.
   *
   * A page that shows "Continue with GitHub" on a server holding no GitHub
   * credentials is a button that fails when pressed, and it is the only way in
   * that page offers.
   */
  authMethods(): { password: boolean; signup: "open" | "closed"; oauth: string[] } {
    const oauth: string[] = [];
    if (process.env.GITHUB_CLIENT_ID) oauth.push("github");
    if (process.env.GOOGLE_CLIENT_ID) oauth.push("google");
    return { password: true, signup: signupOpen() ? "open" : "closed", oauth };
  }

  /**
   * Creates an account, its tenant and its password identity.
   *
   * One tenant per account: an archive is somebody's own, and joining an
   * existing one is what sharing and teams are for.
   *
   * The three rows are written in one transaction, because a user with no
   * identity cannot sign in and an identity with no user is a token subject
   * that resolves to nothing — either half alone is an account that looks
   * created and is not.
   */
  async register(email: string, password: string, displayName?: string, staySignedIn = false): Promise<SignIn> {
    if (!signupOpen()) throw registrationClosed();
    const normalizedEmail = email.trim().toLowerCase();
    const name = displayName?.trim() || normalizedEmail.split("@")[0] || normalizedEmail;
    const userId = uuidV7();
    const tenantId = uuidV7();

    // Without a database, accounts live in memory for as long as the process
    // does. Refusing here instead would leave anyone running locally at the
    // same dead end this endpoint exists to remove.
    if (!this.dataSource) {
      if (this.devUsers.has(normalizedEmail)) {
        throw new ConflictException({
          type: "https://memoar.dev/problems/account-exists",
          title: "An account with that address already exists",
          status: 409,
          code: "account_exists",
        });
      }
      this.devUsers.set(normalizedEmail, {
        id: userId, tenantId, email: normalizedEmail, passwordHash: hashSecret(password), displayName: name,
      });
      return this.signIn({ id: userId, email: normalizedEmail, displayName: name, hasPassword: true }, tenantId, staySignedIn);
    }

    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(UserEntity).insert({
          id: userId, email: normalizedEmail, displayName: name, passwordHash: hashSecret(password),
        });
        await manager.getRepository(AuthIdentityEntity).insert({
          id: uuidV7(),
          kind: "password",
          lookupKey: normalizedEmail,
          tenantId,
          userId,
          secretHash: hashSecret(password),
          scopes: PASSWORD_SCOPES,
          machineId: null, expiresAt: null, revokedAt: null, lastUsedAt: null,
        });
      });
    } catch (error) {
      // Uniqueness is enforced by the database rather than by looking first:
      // two registrations for one address arriving together would both find
      // nothing and both insert.
      if ((error as { code?: string }).code === "23505") {
        throw new ConflictException({
          type: "https://memoar.dev/problems/account-exists",
          title: "An account with that address already exists",
          status: 409,
          code: "account_exists",
        });
      }
      throw error;
    }

    return this.signIn({ id: userId, email: normalizedEmail, displayName: name, hasPassword: true }, tenantId, staySignedIn);
  }

  /**
   * Resolves the caller's own record from the token's subject. The token is the
   * only trusted input here: the id is never taken from the request, so one
   * tenant cannot read another's profile by asking for it.
   */
  async currentUser(context: TenantContext): Promise<SignedInUser> {
    const row = this.dataSource
      ? await this.dataSource.getRepository(UserEntity).findOneBy({ id: context.userId })
      : [...this.devUsers.values()].find((candidate) => candidate.id === context.userId);
    if (!row) throw new UnauthorizedException("Signed-in user no longer exists");
    // Asked of the server, so the web never guesses whether there is a
    // password to change from how somebody happened to sign in.
    const hasPassword = await hasPasswordIdentity({ dataSource: this.dataSource, devUsers: this.devUsers }, context);
    return { id: row.id, email: row.email, displayName: row.displayName, hasPassword };
  }

  /** See password-change.ts. The token is passed because the session it keeps is named by its jti. */
  changePassword(context: TenantContext, token: string | null, currentPassword: string, newPassword: string): Promise<void> {
    const claims = token ? this.tokens.verify(token) : null;
    return changeAccountPassword({ dataSource: this.dataSource, devUsers: this.devUsers }, context, claims, currentPassword, newPassword);
  }

  /** See oauth-sign-in.ts. */
  beginOAuth(provider: string, staySignedIn = false): { url: string; stateNonce: string } {
    return beginOAuthSignIn(this.tokens, provider, staySignedIn);
  }

  /** See oauth-sign-in.ts. The refresh token is the controller's to set as a cookie on the redirect. */
  completeOAuth(provider: string, code: string, state: string, stateNonce: string | null): Promise<{ url: string; refresh: IssuedRefresh }> {
    const deps = { tokens: this.tokens, refreshTokens: this.refreshTokens, dataSource: this.dataSource, devUsers: this.devUsers };
    return completeOAuthSignIn(deps, provider, code, state, stateNonce);
  }

  /**
   * Signs one browser session out, so a stolen or finished session stops
   * working before it expires: the access token, and the refresh token family
   * that would otherwise mint it a successor.
   */
  async logout(token: string | null, refreshToken: string | null): Promise<void> {
    const claims = token ? this.tokens.verify(token) : null;
    if (claims && claims.type === "browser") await this.sessions.revoke(claims);
    if (refreshToken) await this.refreshTokens.revoke(refreshToken);
  }

  createApiKey(context: TenantContext, name: string, scopes: string[]): Promise<{ apiKey: Record<string, unknown>; secret: string }> {
    return this.credentials.createApiKey(context, name, scopes);
  }

  listApiKeys(context: TenantContext): Promise<{ items: Record<string, unknown>[] }> {
    return this.credentials.listApiKeys(context);
  }

  revokeApiKey(context: TenantContext, keyId: string): Promise<boolean> {
    return this.credentials.revokeApiKey(context, keyId);
  }

  issueMachineToken(context: TenantContext, machineId: string): Promise<{ token: string; expiresAt: string }> {
    return this.credentials.issueMachineToken(context, machineId);
  }

  authenticateApiKey(secret: string): Promise<TenantContext | null> {
    return this.credentials.authenticateApiKey(secret);
  }

  async authenticateBearer(token: string): Promise<TenantContext | null> {
    const claims = this.tokens.verify(token);
    if (!claims) return null;
    const context: TenantContext = {
      tenantId: claims.tenantId, userId: claims.sub, scopes: claims.scopes, authType: claims.type,
      ...(claims.machineId ? { machineId: claims.machineId } : {}),
      ...(claims.credentialId ? { credentialId: claims.credentialId } : {}),
      ...(claims.grantId ? { grantId: claims.grantId } : {}),
      ...(claims.clientName ? { clientName: claims.clientName } : {}),
    };
    if (claims.type === "browser" || claims.type === "mcp") return await this.sessionLive(claims) ? context : null;
    if (!claims.machineId) return null;
    if (!await this.credentials.machineTokenLive(token, claims)) return null;
    const machine = await this.store.getMachine(context, claims.machineId);
    if (!machine) return null;
    machine.lastSeenAt = new Date().toISOString();
    await this.store.saveMachine(context, machine);
    return context;
  }

  /** Whether the credential behind a session token is still live; see token-liveness.ts. */
  private sessionLive(claims: TokenClaims): Promise<boolean> {
    return sessionTokenLive(claims, {
      sessions: this.sessions,
      credentials: this.credentials,
      dataSource: this.dataSource,
      devUsers: this.devUsers.values(),
      oauthGrants: this.oauthGrants,
    });
  }
}
