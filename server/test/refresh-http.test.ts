import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApi, str, TEST_ACCOUNT, type TestApi, type TestResponse } from "./helpers/http-app.js";

/**
 * Staying signed in, through the HTTP surface the web app uses.
 *
 * A browser sign-in used to be a one-hour token that nothing renewed, so the
 * app asked for the password again every hour. These pin the cookie the server
 * sets, the exchange at /auth/refresh, and every way the exchange has to stop.
 */
let api: TestApi;

beforeAll(async () => {
  process.env.MEMOAR_SIGNUP = "open";
  api = await startTestApi();
}, 30_000);
afterAll(async () => { if (api) await api.close(); });

/** The memoar_refresh Set-Cookie line of a response, or undefined. */
function refreshSetCookie(response: TestResponse): string | undefined {
  return response.headers.getSetCookie().find((line) => line.startsWith("memoar_refresh="));
}

function cookieToken(response: TestResponse): string {
  const line = refreshSetCookie(response);
  const value = line?.split(";")[0]?.slice("memoar_refresh=".length);
  if (!value) throw new Error(`no refresh cookie set: ${String(line)}`);
  return value;
}

function withCookie(token: string): { token: null; headers: Record<string, string> } {
  return { token: null, headers: { cookie: `memoar_refresh=${token}` } };
}

let accounts = 0;
async function newAccount(): Promise<{ email: string; password: string }> {
  accounts += 1;
  const account = { email: `stay-${accounts}@memoar.test`, password: "a-password-of-real-length" };
  expect((await api.request("POST", "/auth/register", { token: null, body: account })).status).toBe(201);
  return account;
}

async function login(account: { email: string; password: string }, staySignedIn?: boolean): Promise<TestResponse> {
  return api.request("POST", "/auth/login", {
    token: null, body: { ...account, ...(staySignedIn === undefined ? {} : { staySignedIn }) },
  });
}

describe("signing in", () => {
  it("sets an HttpOnly, SameSite=Strict refresh cookie scoped to /v1/auth, and keeps the token out of the body", async () => {
    const response = await login({ email: TEST_ACCOUNT.email, password: TEST_ACCOUNT.password }, true);

    expect(response.status).toBe(200);
    const line = refreshSetCookie(response)!;
    expect(line).toContain("HttpOnly");
    expect(line).toContain("SameSite=Strict");
    expect(line).toContain("Path=/v1/auth");
    expect(line, "a kept sign-in must outlive the browser").toMatch(/Max-Age=\d{7}/u);
    expect(Object.keys(response.body).sort()).toEqual(["accessToken", "expiresAt", "user"]);
    expect(JSON.stringify(response.body)).not.toContain(cookieToken(response));
  });

  it("makes a session cookie when the browser is not to be kept", async () => {
    const response = await login({ email: TEST_ACCOUNT.email, password: TEST_ACCOUNT.password }, false);
    expect(refreshSetCookie(response)).not.toContain("Max-Age");
    // Absent is the same as false, for a client that never asked.
    expect(refreshSetCookie(await login({ email: TEST_ACCOUNT.email, password: TEST_ACCOUNT.password }))).not.toContain("Max-Age");
  });

  it("refuses a staySignedIn that is not a boolean", async () => {
    const response = await api.request("POST", "/auth/login", {
      token: null, body: { email: TEST_ACCOUNT.email, password: TEST_ACCOUNT.password, staySignedIn: "yes" },
    });
    expect(response.status).toBe(400);
  });
});

describe("POST /auth/refresh", () => {
  it("exchanges the cookie for a working access token and a successor cookie", async () => {
    const signedIn = await login({ email: TEST_ACCOUNT.email, password: TEST_ACCOUNT.password }, true);

    const refreshed = await api.request("POST", "/auth/refresh", withCookie(cookieToken(signedIn)));

    expect(refreshed.status).toBe(200);
    expect(Object.keys(refreshed.body).sort()).toEqual(["accessToken", "expiresAt"]);
    expect(cookieToken(refreshed)).not.toBe(cookieToken(signedIn));
    expect(refreshSetCookie(refreshed), "the successor forgot it was to be kept").toMatch(/Max-Age=\d+/u);
    const me = await api.request("GET", "/auth/me", { token: str(refreshed.body, "accessToken") });
    expect(me.status).toBe(200);
  });

  it("answers 401 and clears the cookie without one, or with one it never issued", async () => {
    for (const options of [{ token: null }, withCookie("forged")]) {
      const response = await api.request("POST", "/auth/refresh", options);
      expect(response.status).toBe(401);
      expect(response.body.code).toBe("refresh_rejected");
      expect(refreshSetCookie(response)).toContain("Max-Age=0");
    }
  });

  it("is not answered for a bearer token: the cookie is the only credential it takes", async () => {
    const response = await api.request("POST", "/auth/refresh", {});
    expect(response.status).toBe(401);
  });

  it("has its own request budget per address", async () => {
    // A server of its own, so the count starts at nothing.
    const fresh = await startTestApi();
    const previous = process.env.MEMOAR_REFRESH_RATE_LIMIT;
    process.env.MEMOAR_REFRESH_RATE_LIMIT = "2/60";
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        statuses.push((await fresh.request("POST", "/auth/refresh", { token: null })).status);
      }
      expect(statuses).toEqual([401, 401, 429]);
    } finally {
      process.env.MEMOAR_REFRESH_RATE_LIMIT = previous;
      await fresh.close();
    }
  });
});

describe("signing out", () => {
  it("revokes the refresh token and clears the cookie", async () => {
    const account = await newAccount();
    const signedIn = await login(account, true);
    const token = str(signedIn.body, "accessToken");

    const out = await api.request("POST", "/auth/logout", { token, headers: { cookie: `memoar_refresh=${cookieToken(signedIn)}` } });

    expect(out.status).toBe(204);
    expect(refreshSetCookie(out)).toContain("Max-Age=0");
    expect((await api.request("POST", "/auth/refresh", withCookie(cookieToken(signedIn)))).status).toBe(401);
  });
});

describe("changing the password", () => {
  it("ends the other sign-ins' refresh tokens and keeps the one it was made from", async () => {
    const account = await newAccount();
    const here = await login(account, true);
    const elsewhere = await login(account, true);

    const changed = await api.request("POST", "/auth/password", {
      token: str(here.body, "accessToken"),
      body: { currentPassword: account.password, newPassword: "a-new-password-of-real-length" },
    });
    expect(changed.status).toBe(204);

    expect((await api.request("POST", "/auth/refresh", withCookie(cookieToken(elsewhere)))).status, "the other browser kept renewing").toBe(401);
    const kept = await api.request("POST", "/auth/refresh", withCookie(cookieToken(here)));
    expect(kept.status, "the browser that changed the password was signed out").toBe(200);
    // And keeps renewing after that, now that its tokens postdate the change.
    expect((await api.request("POST", "/auth/refresh", withCookie(cookieToken(kept)))).status).toBe(200);
  });
});
