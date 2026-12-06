import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateDeviceCode, generateUserCode, hashDeviceCode } from "../src/auth/device/codes.js";
import {
  MemoryDeviceAuthorizationStore, PostgresDeviceAuthorizationStore, type DeviceAuthorization, type DeviceAuthorizationStore,
} from "../src/auth/device/device-store.js";
import { uuidV7 } from "../src/ids.js";
import { dockerAvailable, PostgresFixture, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

/**
 * Device sign-ins against both stores. The HTTP suite runs without a
 * database, so the half production runs (the table, its unique indexes and
 * the row lock that makes a token single-use) is proven here.
 */
const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const FIXTURE = new PostgresFixture("memoar-device-authorization-test");
const alice = { userId: "0191cafe-0000-7000-8000-0000000000d1", tenantId: "0191cafe-0000-7000-8000-0000000000d2" };

let dataSource: DataSource | null = null;

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
  await seedAccount(dataSource, { ...alice, email: "alice@example.test" });
}, 300_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

function pending(now: Date, overrides: Partial<DeviceAuthorization> = {}): DeviceAuthorization {
  return {
    id: uuidV7(), deviceCodeHash: hashDeviceCode(generateDeviceCode()), userCode: generateUserCode(), clientName: "laptop",
    status: "pending", userId: null, tenantId: null, interval: 5, createdAt: now,
    expiresAt: new Date(now.valueOf() + 600_000), lastPolledAt: null, decidedAt: null, ...overrides,
  };
}

const implementations: { name: string; skip: boolean; create: () => DeviceAuthorizationStore }[] = [
  { name: "memory", skip: false, create: () => new MemoryDeviceAuthorizationStore() },
  { name: "postgres", skip: !usePostgres, create: () => new PostgresDeviceAuthorizationStore(dataSource!) },
];

for (const implementation of implementations) {
  const suite = implementation.skip ? describe.skip : describe;

  suite(`device authorizations: ${implementation.name}`, () => {
    it("refuses a second request with the same user code, so the caller draws another", async () => {
      const store = implementation.create();
      const now = new Date();
      const first = pending(now);
      expect(await store.insert(first, now)).toBe(true);
      expect(await store.insert(pending(now, { userCode: first.userCode }), now)).toBe(false);
      expect((await store.findByUserCode(first.userCode))?.id).toBe(first.id);
    });

    it("lets one answer through and no second one", async () => {
      const store = implementation.create();
      const now = new Date();
      const record = pending(now);
      await store.insert(record, now);
      const answers = await Promise.all([
        store.decide(record.userCode, { status: "approved", ...alice }, now),
        store.decide(record.userCode, { status: "denied", ...alice }, now),
      ]);
      expect(answers.filter(Boolean)).toHaveLength(1);
    });

    it("hands an approved request out once, even to polls that race", async () => {
      const store = implementation.create();
      const now = new Date();
      const record = pending(now);
      await store.insert(record, now);
      await store.decide(record.userCode, { status: "approved", ...alice }, now);
      const outcomes = await Promise.all([1, 2, 3].map(() => store.poll(record.deviceCodeHash, now)));
      expect(outcomes.filter((outcome) => outcome.kind === "approved")).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.kind === "unknown")).toHaveLength(2);
      expect((await store.findByUserCode(record.userCode))?.status).toBe("redeemed");
    });

    it("will not decide an expired request", async () => {
      const store = implementation.create();
      const now = new Date();
      const record = pending(now, { expiresAt: new Date(now.valueOf() - 1000) });
      await store.insert(record, now);
      expect(await store.decide(record.userCode, { status: "approved", ...alice }, now)).toBe(false);
      expect(await store.poll(record.deviceCodeHash, now)).toEqual({ kind: "expired" });
    });

    it("forgets a request a day after it expired, and not before", async () => {
      const store = implementation.create();
      const now = new Date();
      const old = pending(now, { createdAt: new Date(now.valueOf() - 90_000_000), expiresAt: new Date(now.valueOf() - 86_500_000) });
      const recent = pending(now, { expiresAt: new Date(now.valueOf() - 1000) });
      await store.insert(old, old.createdAt);
      await store.insert(recent, now);
      await store.insert(pending(now), now);
      expect(await store.findByUserCode(old.userCode)).toBeNull();
      expect(await store.findByUserCode(recent.userCode)).not.toBeNull();
    });

    it("keeps only a digest of the device code", async () => {
      const store = implementation.create();
      const now = new Date();
      const deviceCode = generateDeviceCode();
      const record = pending(now, { deviceCodeHash: hashDeviceCode(deviceCode) });
      await store.insert(record, now);
      const stored = await store.findByUserCode(record.userCode);
      expect(JSON.stringify(stored)).not.toContain(deviceCode);
      expect(await store.poll(hashDeviceCode(deviceCode), now)).toEqual({ kind: "pending" });
    });
  });
}
