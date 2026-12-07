import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TenantContext } from "../src/archive-store.js";
import { TokenService } from "../src/auth/tokens.js";
import { uuidV7 } from "../src/ids.js";
import { MemoryOAuthAuthorizationStore, PostgresOAuthAuthorizationStore, type OAuthAuthorizationStore } from "../src/mcp-oauth/authorization-store.js";
import { OAuthAuthorizationService } from "../src/mcp-oauth/authorization.service.js";
import { MemoryOAuthClientStore, PostgresOAuthClientStore, type OAuthClientStore } from "../src/mcp-oauth/client-store.js";
import { ConnectedAppsService } from "../src/mcp-oauth/connected-apps.service.js";
import { digest } from "../src/mcp-oauth/crypto.js";
import { grantTokenLive } from "../src/mcp-oauth/grant-liveness.js";
import { MemoryOAuthGrantStore, type OAuthGrantStore } from "../src/mcp-oauth/grant-store.js";
import { PostgresOAuthGrantStore } from "../src/mcp-oauth/grant-store.postgres.js";
import { OAuthError } from "../src/mcp-oauth/oauth-error.js";
import { ClientRegistrationService } from "../src/mcp-oauth/registration.service.js";
import { OAuthTokenService, type TokenResponse } from "../src/mcp-oauth/token.service.js";
import { pkce, REDIRECT_URI, RESOURCE } from "./helpers/oauth-flow.js";
import { dockerAvailable, PostgresFixture, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/**
 * The OAuth services against both stores. The HTTP suites run without a
 * database, so the half production runs (the tables, the foreign keys, and the
 * conditional updates that make a code and a refresh token single-use) is
 * proven here, together with what HTTP cannot reach: a code that expired.
 */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const FIXTURE = new PostgresFixture("memoar-mcp-oauth-test");
const alice: TenantContext = {
  userId: "0191cafe-0000-7000-8000-0000000000e1", tenantId: "0191cafe-0000-7000-8000-0000000000e2", scopes: ["*"], authType: "browser",
};
const bob: TenantContext = { ...alice, userId: "0191cafe-0000-7000-8000-0000000000e3", tenantId: "0191cafe-0000-7000-8000-0000000000e4" };

let dataSource: DataSource | null = null;

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
  await seedAccount(dataSource, { ...alice, email: "alice@example.test" });
  await seedAccount(dataSource, { ...bob, email: "bob@example.test" });
}, 300_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

interface Stores { clients: OAuthClientStore; authorizations: OAuthAuthorizationStore; grants: OAuthGrantStore }

const implementations: { name: string; skip: boolean; create: () => Stores }[] = [
  {
    name: "memory", skip: false,
    create: () => ({ clients: new MemoryOAuthClientStore(), authorizations: new MemoryOAuthAuthorizationStore(), grants: new MemoryOAuthGrantStore() }),
  },
  {
    name: "postgres", skip: !usePostgres,
    create: () => ({
      clients: new PostgresOAuthClientStore(dataSource!),
      authorizations: new PostgresOAuthAuthorizationStore(dataSource!),
      grants: new PostgresOAuthGrantStore(dataSource!),
    }),
  },
];

function services(stores: Stores) {
  const tokens = new TokenService();
  return {
    tokens,
    stores,
    registration: new ClientRegistrationService(stores.clients),
    authorization: new OAuthAuthorizationService(stores.clients, stores.authorizations),
    token: new OAuthTokenService(tokens, stores.clients, stores.authorizations, stores.grants),
    apps: new ConnectedAppsService(stores.grants, stores.clients),
  };
}

type Services = ReturnType<typeof services>;

async function codeFor(s: Services, owner: TenantContext = alice): Promise<{ clientId: string; code: string; verifier: string }> {
  const registered = await s.registration.register({ client_name: "Store Test", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" });
  const clientId = String(registered.client_id);
  const challenge = pkce();
  const consent = new URL(await s.authorization.authorize({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT_URI, code_challenge: challenge.challenge,
    code_challenge_method: "S256", resource: RESOURCE,
  }));
  const { redirectTo } = await s.authorization.decide(owner, consent.searchParams.get("request")!, true);
  return { clientId, code: new URL(redirectTo).searchParams.get("code")!, verifier: challenge.verifier };
}

async function refused(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OAuthError) return error.code;
    throw error;
  }
  return "accepted";
}

for (const implementation of implementations) {
  const suite = implementation.skip ? describe.skip : describe;

  suite(`mcp oauth: ${implementation.name}`, () => {
    it("exchanges a code once, even when the exchanges race", async () => {
      const s = services(implementation.create());
      const { clientId, code, verifier } = await codeFor(s);
      const request = { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId };
      const outcomes = await Promise.allSettled([1, 2, 3].map(() => s.token.token(request, undefined)));
      // Exactly one exchange wins. A loser that arrives after the winner has
      // recorded its grant is a replay and revokes it, which is the rule, so
      // whether the grant survives depends on timing and is not asserted.
      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      const losers = outcomes.flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason as OAuthError] : []);
      expect(losers.map((error) => error.code)).toEqual(["invalid_grant", "invalid_grant"]);
    });

    it("refuses a code that expired before it was exchanged", async () => {
      const s = services(implementation.create());
      const { clientId, verifier } = await codeFor(s);
      const code = "expired-code-value-expired-code-value-123456";
      const now = new Date();
      const client = await s.stores.clients.findByClientId(clientId);
      await s.stores.authorizations.insert({
        id: uuidV7(), handle: `handle-${uuidV7()}`, clientId: client!.id, redirectUri: REDIRECT_URI, state: null,
        codeChallenge: "unused", scopes: ["mcp:use"], resource: RESOURCE, status: "approved",
        userId: alice.userId, tenantId: alice.tenantId, codeHash: digest(code), codeExpiresAt: new Date(now.valueOf() - 1000),
        grantId: null, createdAt: now, expiresAt: new Date(now.valueOf() + 600_000), decidedAt: now,
      });
      expect(await refused(s.token.token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId }, undefined)))
        .toBe("invalid_grant");
    });

    it("retires a refresh token once under a race, and revokes the grant on reuse", async () => {
      const s = services(implementation.create());
      const { clientId, code, verifier } = await codeFor(s);
      const first = await s.token.token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId }, undefined);
      const hash = digest(first.refresh_token!);
      const claims = await Promise.all([1, 2, 3].map(() => s.stores.grants.claimRefresh(hash, new Date())));
      expect(claims.filter((claim) => claim?.claimed)).toHaveLength(1);
      const grantId = s.tokens.verify(first.access_token)!.grantId!;
      expect(await refused(s.token.token({ grant_type: "refresh_token", refresh_token: first.refresh_token!, client_id: clientId }, undefined)))
        .toBe("invalid_grant");
      expect((await s.stores.grants.findGrant(grantId))?.revokedAt).not.toBeNull();
    });

    it("lets only the owner revoke an app, and checks audience and grant on every use", async () => {
      const s = services(implementation.create());
      const { clientId, code, verifier } = await codeFor(s);
      const issued: TokenResponse = await s.token.token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId }, undefined);
      const claims = s.tokens.verify(issued.access_token)!;
      expect(claims).toMatchObject({ type: "mcp", aud: RESOURCE, sub: alice.userId, scopes: ["mcp:use", "archive:write"] });
      expect(await grantTokenLive(claims, s.stores.grants)).toBe(true);
      expect(await grantTokenLive({ ...claims, aud: "https://other.example/mcp" }, s.stores.grants)).toBe(false);
      expect(await grantTokenLive({ ...claims, sub: bob.userId }, s.stores.grants)).toBe(false);
      expect((await s.stores.grants.findGrant(claims.grantId!))?.lastUsedAt).not.toBeNull();

      expect(await s.stores.grants.revokeGrant(claims.grantId!, new Date(), { userId: bob.userId, tenantId: bob.tenantId })).toBe(false);
      await s.apps.revoke(alice, claims.grantId!);
      expect(await grantTokenLive(claims, s.stores.grants)).toBe(false);
      expect((await s.apps.list(alice)).items.map((item) => item.id)).not.toContain(claims.grantId);
    });

    it("binds an approval to the account that gave it", async () => {
      const s = services(implementation.create());
      const { clientId, code, verifier } = await codeFor(s, bob);
      const issued = await s.token.token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId }, undefined);
      expect(s.tokens.verify(issued.access_token)).toMatchObject({ sub: bob.userId, tenantId: bob.tenantId });
      expect((await s.apps.list(alice)).items.map((item) => item.id)).not.toContain(s.tokens.verify(issued.access_token)!.grantId);
    });
  });
}
