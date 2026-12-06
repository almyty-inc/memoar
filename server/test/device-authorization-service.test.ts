import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import type { AuthService } from "../src/auth/auth.service.js";
import { normalizeUserCode } from "../src/auth/device/codes.js";
import { DeviceAuthorizationService } from "../src/auth/device/device.service.js";
import { judgePoll, MemoryDeviceAuthorizationStore, type DeviceAuthorization } from "../src/auth/device/device-store.js";
import { TokenService } from "../src/auth/tokens.js";

/**
 * The parts of a device sign-in that need a clock the HTTP suite cannot move:
 * expiry, and the polling interval.
 */
const alice: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-0000000000a1", userId: "0191cafe-0000-7000-8000-0000000000a2", scopes: ["*"], authType: "browser",
};

function service(clock: { now: Date }) {
  const accounts = {
    currentUser: (context: TenantContext) => Promise.resolve({ id: context.userId, email: "alice@example.test", displayName: "Alice", hasPassword: true }),
  } as unknown as AuthService;
  return new DeviceAuthorizationService(new MemoryDeviceAuthorizationStore(), new TokenService(), accounts, () => clock.now);
}

function later(clock: { now: Date }, seconds: number): void {
  clock.now = new Date(clock.now.valueOf() + seconds * 1000);
}

async function problemCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return String((error as { getResponse(): { code: string } }).getResponse().code);
  }
  throw new Error("expected a problem");
}

describe("expiry", () => {
  it("tells a client still polling after ten minutes that its code expired", async () => {
    const clock = { now: new Date("2026-12-01T10:00:00Z") };
    const devices = service(clock);
    const { deviceCode } = await devices.start("laptop");
    later(clock, 600);
    expect(await problemCode(devices.redeem(deviceCode))).toBe("expired_token");
  });

  it("will not approve an expired code, and says it expired", async () => {
    const clock = { now: new Date("2026-12-01T10:00:00Z") };
    const devices = service(clock);
    const { userCode, deviceCode } = await devices.start("laptop");
    later(clock, 601);
    expect(await problemCode(devices.describe(alice, userCode))).toBe("device_code_expired");
    expect(await problemCode(devices.decide(alice, userCode, true))).toBe("device_code_expired");
    expect(await problemCode(devices.redeem(deviceCode))).toBe("expired_token");
  });

  it("does not hand out an approved session once the codes have expired", async () => {
    const clock = { now: new Date("2026-12-01T10:00:00Z") };
    const devices = service(clock);
    const { userCode, deviceCode } = await devices.start("laptop");
    await devices.decide(alice, userCode, true);
    later(clock, 600);
    expect(await problemCode(devices.redeem(deviceCode))).toBe("expired_token");
  });
});

describe("the polling interval", () => {
  it("is honoured with a second of leeway for network jitter", async () => {
    const clock = { now: new Date("2026-12-01T10:00:00Z") };
    const devices = service(clock);
    const { deviceCode } = await devices.start("laptop");
    expect(await problemCode(devices.redeem(deviceCode))).toBe("authorization_pending");
    later(clock, 3);
    expect(await problemCode(devices.redeem(deviceCode))).toBe("slow_down");
    later(clock, 4.2);
    expect(await problemCode(devices.redeem(deviceCode))).toBe("authorization_pending");
  });

  it("gives an approved session even to an eager poll", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const record: DeviceAuthorization = {
      id: "id", deviceCodeHash: "hash", userCode: "BCDF-GHJK", clientName: "laptop", status: "approved",
      userId: alice.userId, tenantId: alice.tenantId, interval: 5, createdAt: now,
      expiresAt: new Date(now.valueOf() + 600_000), lastPolledAt: now, decidedAt: now,
    };
    expect(judgePoll(record, now)).toEqual({
      outcome: { kind: "approved", userId: alice.userId, tenantId: alice.tenantId },
      update: { lastPolledAt: now, status: "redeemed" },
    });
  });
});

describe("the session handed out", () => {
  it("belongs to the account that approved it, with a password sign-in's scopes and lifetime", async () => {
    const clock = { now: new Date() };
    const devices = service(clock);
    const { userCode, deviceCode } = await devices.start("laptop");
    await devices.decide(alice, userCode, true);
    const session = await devices.redeem(deviceCode);
    const claims = new TokenService().verify(session.accessToken)!;
    expect(claims).toMatchObject({ sub: alice.userId, tenantId: alice.tenantId, type: "browser" });
    expect(claims.scopes).toEqual(["archive:read", "archive:write", "sharing:write", "keys:write", "machines:write", "ingest:write", "mcp:use"]);
    expect(claims.exp - Math.floor(claims.iat!)).toBe(3600);
    expect(session.user.email).toBe("alice@example.test");
  });
});

describe("user codes", () => {
  it("forgive case, spaces and dashes, and refuse anything outside the alphabet", () => {
    expect(normalizeUserCode("bcdf ghjk")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("BCDF-GHJK")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("BCDF-GHJ")).toBeNull();
    expect(normalizeUserCode("ABCD-EFGH")).toBeNull();
    expect(normalizeUserCode("BCDF-GHJ0")).toBeNull();
  });
});
