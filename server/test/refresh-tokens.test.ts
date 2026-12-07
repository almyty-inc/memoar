import type { DataSource } from "typeorm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthService } from "../src/auth/auth.service.js";
import { BrowserSessionService } from "../src/auth/browser-sessions.js";
import { CredentialsService } from "../src/auth/credentials.service.js";
import { REFRESH_LIFETIME, ROTATION_GRACE_MS, RefreshTokenService } from "../src/auth/refresh-tokens.service.js";
import { TokenService } from "../src/auth/tokens.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { RefreshTokenEntity } from "../src/entities.js";
import { dockerAvailable, PostgresFixture, startPostgres, stopPostgres } from "./helpers/postgres.js";

/**
 * Refresh tokens against both stores.
 *
 * The memory store is what the HTTP suite and a local run use. Postgres is what
 * production uses, and the only one where two requests can really race on one
 * token. One set of expectations runs against each.
 */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const FIXTURE = new PostgresFixture("memoar-refresh-tokens-test");
const PASSWORD = "a-password-of-real-length";

let dataSource: DataSource | null = null;

beforeAll(async () => {
  process.env.MEMOAR_SIGNUP = "open";
  if (usePostgres) dataSource = await startPostgres(FIXTURE);
}, 300_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

afterEach(() => { vi.useRealTimers(); });

/** Moves the clock without touching the timers the database driver runs on. */
function advance(milliseconds: number): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + milliseconds);
}

function services(database: DataSource | null): { auth: AuthService; tokens: TokenService } {
  const tokens = new TokenService();
  const store = new DevArchiveStore();
  const auth = new AuthService(
    tokens, database, store, new BrowserSessionService(database), new CredentialsService(tokens, database, store),
    new RefreshTokenService(tokens, database),
  );
  return { auth, tokens };
}

let accounts = 0;
/** A new account per test, signed in, so no test inherits another's family. */
async function signedIn(auth: AuthService, staySignedIn = true) {
  accounts += 1;
  const email = `refresh-${accounts}-${Date.now()}@memoar.test`;
  await auth.register(email, PASSWORD);
  return auth.login(email, PASSWORD, staySignedIn);
}

const implementations = [
  { name: "memory", skip: false, database: () => null },
  { name: "postgres", skip: !usePostgres, database: () => dataSource },
];

for (const implementation of implementations) {
  const suite = implementation.skip ? describe.skip : describe;

  suite(`refresh tokens: ${implementation.name}`, () => {
    it("issues a refresh token beside the access token, and the right lifetime for the choice", async () => {
      const { auth } = services(implementation.database());
      const kept = await signedIn(auth, true);
      const notKept = await signedIn(auth, false);

      expect(kept.refresh.token.length).toBeGreaterThanOrEqual(43);
      expect(kept.refresh.persistent).toBe(true);
      expect(kept.refresh.expiresAt.valueOf() - Date.now()).toBeGreaterThan(REFRESH_LIFETIME.persistent.idleSeconds * 1000 - 5_000);
      expect(notKept.refresh.persistent).toBe(false);
      expect(notKept.refresh.expiresAt.valueOf() - Date.now()).toBeLessThanOrEqual(REFRESH_LIFETIME.session.idleSeconds * 1000);
    });

    it("rotates: a refresh returns a working access token and a successor", async () => {
      const { auth, tokens } = services(implementation.database());
      const first = await signedIn(auth);

      const second = await auth.refresh(first.refresh.token);

      expect(second?.refresh).not.toBeNull();
      expect(second!.refresh!.token).not.toBe(first.refresh.token);
      expect(second!.accessToken).not.toBe(first.accessToken);
      expect(await auth.authenticateBearer(second!.accessToken)).not.toBeNull();
      expect(tokens.verify(second!.accessToken)?.type).toBe("browser");
      // The successor works in turn.
      expect(await auth.refresh(second!.refresh!.token)).not.toBeNull();
    });

    it("revokes the whole family when a retired token comes back after the grace window", async () => {
      const { auth } = services(implementation.database());
      const first = await signedIn(auth);
      const second = await auth.refresh(first.refresh.token);

      advance(ROTATION_GRACE_MS + 1_000);
      expect(await auth.refresh(first.refresh.token), "a replayed token was accepted").toBeNull();
      expect(await auth.refresh(second!.refresh!.token), "the thief's replay left the family alive").toBeNull();
    });

    it("answers a second tab racing the first without forking or revoking the family", async () => {
      const { auth } = services(implementation.database());
      const first = await signedIn(auth);
      const winner = await auth.refresh(first.refresh.token);

      const loser = await auth.refresh(first.refresh.token);

      expect(loser?.accessToken).toBeTruthy();
      expect(loser?.refresh, "a retired token minted a second successor").toBeNull();
      expect(await auth.refresh(winner!.refresh!.token)).not.toBeNull();
    });

    it("refuses a token past its expiry", async () => {
      const { auth } = services(implementation.database());
      const session = await signedIn(auth, false);

      advance(REFRESH_LIFETIME.session.idleSeconds * 1000 + 1_000);

      expect(await auth.refresh(session.refresh.token)).toBeNull();
    });

    it("refuses a token nobody issued", async () => {
      const { auth } = services(implementation.database());
      expect(await auth.refresh("not-a-token-this-server-issued")).toBeNull();
    });

    it("ends the family on sign-out", async () => {
      const { auth } = services(implementation.database());
      const session = await signedIn(auth);
      const next = await auth.refresh(session.refresh.token);

      await auth.logout(next!.accessToken, next!.refresh!.token);

      expect(await auth.refresh(next!.refresh!.token)).toBeNull();
      expect(await auth.authenticateBearer(next!.accessToken)).toBeNull();
    });

    it("ends the other sign-ins on a password change and keeps the one it was made from", async () => {
      const { auth, tokens } = services(implementation.database());
      const email = `cutoff-${Date.now()}-${implementation.name}@memoar.test`;
      await auth.register(email, PASSWORD);
      const here = await auth.login(email, PASSWORD, true);
      const elsewhere = await auth.login(email, PASSWORD, true);
      const claims = tokens.verify(here.accessToken)!;

      await auth.changePassword(
        { tenantId: claims.tenantId, userId: claims.sub, scopes: claims.scopes, authType: "browser" },
        here.accessToken, PASSWORD, "a-new-password-of-real-length",
      );

      expect(await auth.refresh(elsewhere.refresh.token), "the other browser kept renewing").toBeNull();
      expect(await auth.refresh(here.refresh.token)).not.toBeNull();
    });

    it("ends the family when the access token minted beside it was signed out", async () => {
      // Signing out with only the access token in hand (an older client) must
      // not leave a refresh token able to mint its replacement.
      const { auth } = services(implementation.database());
      const session = await signedIn(auth);

      await auth.logout(session.accessToken, null);

      expect(await auth.refresh(session.refresh.token)).toBeNull();
    });
  });
}

const postgresSuite = usePostgres ? describe : describe.skip;

postgresSuite("refresh tokens: postgres only", () => {
  it("stores a digest, never the token", async () => {
    const { auth } = services(dataSource);
    const session = await signedIn(auth);
    const rows = await dataSource!.getRepository(RefreshTokenEntity).find();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.tokenHash).not.toBe(session.refresh.token);
  });

  it("lets exactly one of two simultaneous refreshes mint a successor", async () => {
    const { auth } = services(dataSource);
    const session = await signedIn(auth);

    const results = await Promise.all([auth.refresh(session.refresh.token), auth.refresh(session.refresh.token)]);

    expect(results.every((result) => result !== null)).toBe(true);
    expect(results.filter((result) => result?.refresh).length).toBe(1);
  });
});
