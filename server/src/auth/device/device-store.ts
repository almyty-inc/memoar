import { DataSource, LessThan } from "typeorm";

import { DeviceAuthorizationEntity, type DeviceAuthorizationStatus } from "../../entities.js";

export interface DeviceAuthorization {
  id: string;
  deviceCodeHash: string;
  userCode: string;
  clientName: string;
  status: DeviceAuthorizationStatus;
  userId: string | null;
  tenantId: string | null;
  interval: number;
  createdAt: Date;
  expiresAt: Date;
  lastPolledAt: Date | null;
  decidedAt: Date | null;
}

/** What a browser decided, and who decided it. */
export interface DeviceDecision {
  status: "approved" | "denied";
  userId: string;
  tenantId: string;
}

/** What one poll for the token comes to. */
export type PollOutcome =
  | { kind: "pending" }
  | { kind: "slow_down" }
  | { kind: "expired" }
  | { kind: "denied" }
  | { kind: "unknown" }
  | { kind: "approved"; userId: string; tenantId: string };

export const DEVICE_AUTHORIZATION_STORE = Symbol("DEVICE_AUTHORIZATION_STORE");

export interface DeviceAuthorizationStore {
  /** False when a code collides with one already stored, so the caller draws again. */
  insert(record: DeviceAuthorization, now: Date): Promise<boolean>;
  findByUserCode(userCode: string): Promise<DeviceAuthorization | null>;
  /** Records a decision on a pending, unexpired request. False when there was none to decide. */
  decide(userCode: string, decision: DeviceDecision, now: Date): Promise<boolean>;
  /** Judges one poll and records it, in one step, so a token is handed out once. */
  poll(deviceCodeHash: string, now: Date): Promise<PollOutcome>;
}

/** How long a finished request is kept, so a late poll learns it expired rather than that it never existed. */
const KEPT_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1000;

/**
 * Leeway on the polling interval. A client that waits the interval after each
 * answer arrives a little early now and then by network jitter, and that is
 * not a client polling too fast.
 */
const POLL_LEEWAY_MS = 1000;

/**
 * The answer to one poll, and the change it makes. Shared by both stores so
 * they cannot disagree about what a poll means.
 */
export function judgePoll(record: DeviceAuthorization | null, now: Date): { outcome: PollOutcome; update?: Partial<DeviceAuthorization> } {
  if (!record || record.status === "redeemed") return { outcome: { kind: "unknown" } };
  if (record.expiresAt <= now) return { outcome: { kind: "expired" } };
  const polled = { lastPolledAt: now };
  if (record.status === "denied") return { outcome: { kind: "denied" }, update: polled };
  if (record.status === "approved" && record.userId && record.tenantId) {
    return { outcome: { kind: "approved", userId: record.userId, tenantId: record.tenantId }, update: { ...polled, status: "redeemed" } };
  }
  const early = record.lastPolledAt !== null
    && now.valueOf() - record.lastPolledAt.valueOf() < record.interval * 1000 - POLL_LEEWAY_MS;
  return { outcome: { kind: early ? "slow_down" : "pending" }, update: polled };
}

/** Used when there is no database: development, and the HTTP test suite. */
export class MemoryDeviceAuthorizationStore implements DeviceAuthorizationStore {
  private readonly rows = new Map<string, DeviceAuthorization>();

  insert(record: DeviceAuthorization, now: Date): Promise<boolean> {
    for (const [id, row] of this.rows) {
      if (row.expiresAt.valueOf() + KEPT_AFTER_EXPIRY_MS < now.valueOf()) this.rows.delete(id);
    }
    const taken = [...this.rows.values()].some((row) => row.userCode === record.userCode || row.deviceCodeHash === record.deviceCodeHash);
    if (!taken) this.rows.set(record.id, { ...record });
    return Promise.resolve(!taken);
  }

  findByUserCode(userCode: string): Promise<DeviceAuthorization | null> {
    const row = [...this.rows.values()].find((candidate) => candidate.userCode === userCode);
    return Promise.resolve(row ? { ...row } : null);
  }

  decide(userCode: string, decision: DeviceDecision, now: Date): Promise<boolean> {
    const row = [...this.rows.values()].find((candidate) => candidate.userCode === userCode);
    if (!row || row.status !== "pending" || row.expiresAt <= now) return Promise.resolve(false);
    Object.assign(row, decision, { decidedAt: now });
    return Promise.resolve(true);
  }

  poll(deviceCodeHash: string, now: Date): Promise<PollOutcome> {
    const row = [...this.rows.values()].find((candidate) => candidate.deviceCodeHash === deviceCodeHash) ?? null;
    const { outcome, update } = judgePoll(row, now);
    if (row && update) Object.assign(row, update);
    return Promise.resolve(outcome);
  }
}

export class PostgresDeviceAuthorizationStore implements DeviceAuthorizationStore {
  constructor(private readonly dataSource: DataSource) {}

  async insert(record: DeviceAuthorization, now: Date): Promise<boolean> {
    const repository = this.dataSource.getRepository(DeviceAuthorizationEntity);
    await repository.delete({ expiresAt: LessThan(new Date(now.valueOf() - KEPT_AFTER_EXPIRY_MS)) });
    try {
      await repository.insert(record);
      return true;
    } catch (error) {
      // A unique index refused a code. The caller draws a fresh pair.
      if ((error as { code?: string }).code === "23505") return false;
      throw error;
    }
  }

  findByUserCode(userCode: string): Promise<DeviceAuthorization | null> {
    return this.dataSource.getRepository(DeviceAuthorizationEntity).findOneBy({ userCode });
  }

  async decide(userCode: string, decision: DeviceDecision, now: Date): Promise<boolean> {
    // One conditional update, so two browsers answering at once cannot both win.
    const result = await this.dataSource.getRepository(DeviceAuthorizationEntity)
      .createQueryBuilder()
      .update()
      .set({ ...decision, decidedAt: now })
      .where(`"userCode" = :userCode AND status = 'pending' AND "expiresAt" > :now`, { userCode, now })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  poll(deviceCodeHash: string, now: Date): Promise<PollOutcome> {
    // The row is locked while it is judged, so two polls racing for an
    // approved request cannot both be handed the token.
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(DeviceAuthorizationEntity);
      const row = await repository.findOne({ where: { deviceCodeHash }, lock: { mode: "pessimistic_write" } });
      const { outcome, update } = judgePoll(row, now);
      if (row && update) await repository.update({ id: row.id }, update);
      return outcome;
    });
  }
}
