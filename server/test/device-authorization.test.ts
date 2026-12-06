import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApi, str, TEST_ACCOUNT, type JsonBody, type TestApi } from "./helpers/http-app.js";

/**
 * Browser sign-in for the CLI (RFC 8628), through the real application: the
 * guard, the validation pipe, the problem filter and the routes.
 *
 * A second account is registered so that one tenant can try to read and
 * answer another's codes. Expiry needs a clock this suite cannot move, so it
 * is proven in device-authorization-service.test.ts.
 */
let api: TestApi;
let other: string;

const OTHER_ACCOUNT = { email: "second@memoar.test", password: "second-account-password" };

beforeAll(async () => {
  api = await startTestApi({ WEB_ORIGIN: "https://app.memoar.test,https://other.memoar.test", MEMOAR_SIGNUP: "open" });
  const registered = await api.request("POST", "/auth/register", { token: null, body: OTHER_ACCOUNT });
  other = str(registered.body, "accessToken");
}, 30_000);
afterAll(async () => { if (api) await api.close(); });

async function start(clientName = "laptop"): Promise<{ deviceCode: string; userCode: string; body: JsonBody; status: number }> {
  const response = await api.request("POST", "/auth/device", { token: null, body: { clientName } });
  if (response.status !== 201) return { deviceCode: "", userCode: "", body: response.body, status: response.status };
  return { deviceCode: str(response.body, "deviceCode"), userCode: str(response.body, "userCode"), body: response.body, status: response.status };
}

function poll(deviceCode: string) {
  return api.request("POST", "/auth/device/token", { token: null, body: { deviceCode } });
}

function claims(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
}

describe("starting a device sign-in", () => {
  it("hands out a typeable code and a page of the web app to type it into", async () => {
    const started = await start();
    expect(started.status).toBe(201);
    expect(started.userCode).toMatch(/^[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}$/u);
    expect(started.deviceCode.length).toBeGreaterThanOrEqual(43);
    expect(started.body.verificationUri).toBe("https://app.memoar.test/device");
    expect(started.body.verificationUriComplete).toBe(`https://app.memoar.test/device?code=${started.userCode}`);
    expect(started.body.expiresIn).toBe(600);
    expect(started.body.interval).toBe(5);
  });

  it("refuses a client name that could pass itself off as something else", async () => {
    expect((await start("laptop\n\u001b[2Japproved")).status).toBe(400);
    expect((await start("   ")).status).toBe(400);
    expect((await api.request("POST", "/auth/device", { token: null, body: {} })).status).toBe(400);
  });
});

describe("polling for the token", () => {
  it("says the sign-in is pending until somebody answers", async () => {
    const { deviceCode } = await start();
    const pending = await poll(deviceCode);
    expect(pending.status).toBe(428);
    expect(pending.body.code).toBe("authorization_pending");
  });

  it("asks a client that polls faster than the interval to slow down", async () => {
    const { deviceCode } = await start();
    await poll(deviceCode);
    const early = await poll(deviceCode);
    expect(early.status).toBe(429);
    expect(early.body.code).toBe("slow_down");
  });

  it("does not recognise a device code it never issued", async () => {
    const unknown = await poll("not-a-device-code");
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe("invalid_grant");
  });
});

describe("approving", () => {
  it("hands the session out once, and the device code is spent after that", async () => {
    const { deviceCode, userCode } = await start();
    expect((await api.request("POST", "/auth/device/approve", { body: { userCode, approve: true } })).status).toBe(204);

    const granted = await poll(deviceCode);
    expect(granted.status).toBe(200);
    const token = str(granted.body, "accessToken");
    expect(granted.body.user).toMatchObject({ email: TEST_ACCOUNT.email });
    const me = await api.request("GET", "/auth/me", { token });
    expect(me.body.email).toBe(TEST_ACCOUNT.email);

    const again = await poll(deviceCode);
    expect(again.status).toBe(400);
    expect(again.body.code).toBe("invalid_grant");
  });

  it("issues exactly what a password sign-in issues, no more", async () => {
    const { deviceCode, userCode } = await start();
    await api.request("POST", "/auth/device/approve", { body: { userCode, approve: true } });
    const device = claims(str((await poll(deviceCode)).body, "accessToken"));
    const password = claims(str((await api.request("POST", "/auth/login", { token: null, body: TEST_ACCOUNT })).body, "accessToken"));

    expect(device.scopes).toEqual(password.scopes);
    expect(device.type).toBe("browser");
    expect(device.sub).toBe(password.sub);
    expect(device.tenantId).toBe(password.tenantId);
    expect(Object.keys(device).sort()).toEqual(Object.keys(password).sort());
    const lifetime = (body: Record<string, unknown>) => Number(body.exp) - Math.floor(Number(body.iat));
    expect(Math.abs(lifetime(device) - lifetime(password))).toBeLessThanOrEqual(1);
  });

  it("accepts the code however it is typed", async () => {
    const { userCode } = await start("typed loosely");
    const loose = ` ${userCode.replace("-", "").toLowerCase()} `;
    const described = await api.request("GET", `/auth/device/${encodeURIComponent(loose)}`);
    expect(described.status).toBe(200);
    expect(described.body).toMatchObject({ userCode, clientName: "typed loosely" });
    expect(typeof described.body.createdAt).toBe("string");
    expect(typeof described.body.expiresAt).toBe("string");
  });

  it("tells the client the browser said no", async () => {
    const { deviceCode, userCode } = await start();
    expect((await api.request("POST", "/auth/device/approve", { body: { userCode, approve: false } })).status).toBe(204);
    const denied = await poll(deviceCode);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("access_denied");
  });

  it("says a code that was already answered is used, to the account that answered it", async () => {
    const { userCode } = await start();
    await api.request("POST", "/auth/device/approve", { body: { userCode, approve: true } });
    const described = await api.request("GET", `/auth/device/${userCode}`);
    expect(described.status).toBe(409);
    expect(described.body.code).toBe("device_code_used");
    const twice = await api.request("POST", "/auth/device/approve", { body: { userCode, approve: false } });
    expect(twice.status).toBe(409);
  });

  it("does not know a code nobody issued", async () => {
    const unknown = await api.request("GET", "/auth/device/BCDF-GHJK");
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("device_code_unknown");
    expect((await api.request("GET", "/auth/device/not-a-code")).status).toBe(404);
    expect((await api.request("POST", "/auth/device/approve", { body: { userCode: "BCDF-GHJK", approve: true } })).status).toBe(404);
  });
});

describe("who may answer", () => {
  it("keeps a code one account answered away from every other account", async () => {
    const { userCode } = await start("alice's laptop");
    await api.request("POST", "/auth/device/approve", { body: { userCode, approve: true } });

    const read = await api.request("GET", `/auth/device/${userCode}`, { token: other });
    expect(read.status).toBe(404);
    expect(read.body.code).toBe("device_code_unknown");
    expect(JSON.stringify(read.body)).not.toContain("alice's laptop");
    const overturned = await api.request("POST", "/auth/device/approve", { token: other, body: { userCode, approve: false } });
    expect(overturned.status).toBe(404);
  });

  it("signs the client in as whoever approved it", async () => {
    const { deviceCode, userCode } = await start();
    await api.request("POST", "/auth/device/approve", { token: other, body: { userCode, approve: true } });
    const granted = await poll(deviceCode);
    expect(granted.body.user).toMatchObject({ email: OTHER_ACCOUNT.email });
    expect(claims(str(granted.body, "accessToken")).tenantId).toBe(claims(other).tenantId);
  });

  it("takes an answer only from a signed-in browser, not from an API key", async () => {
    const { userCode } = await start();
    const created = await api.request("POST", "/auth/api-keys", { body: { name: "script", scopes: ["archive:read", "archive:write"] } });
    const headers = { "x-memoar-key": str(created.body, "secret") };
    const read = await api.request("GET", `/auth/device/${userCode}`, { token: null, headers });
    expect(read.status).toBe(403);
    expect(read.body.code).toBe("browser_session_required");
    const approved = await api.request("POST", "/auth/device/approve", { token: null, headers, body: { userCode, approve: true } });
    expect(approved.status).toBe(403);
  });

  it("asks for a session before saying anything about a code", async () => {
    const { userCode } = await start();
    expect((await api.request("GET", `/auth/device/${userCode}`, { token: null })).status).toBe(401);
    expect((await api.request("POST", "/auth/device/approve", { token: null, body: { userCode, approve: true } })).status).toBe(401);
  });
});
