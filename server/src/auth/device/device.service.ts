import { Inject, Injectable } from "@nestjs/common";

import type { TenantContext } from "../../archive-store.js";
import { PASSWORD_SCOPES } from "../../bootstrap-account.js";
import { uuidV7 } from "../../ids.js";
import { AuthService, type AuthSession } from "../auth.service.js";
import { TokenService } from "../tokens.js";
import { generateDeviceCode, generateUserCode, hashDeviceCode, normalizeUserCode } from "./codes.js";
import * as problems from "./device-problems.js";
import { DEVICE_AUTHORIZATION_STORE, type DeviceAuthorization, type DeviceAuthorizationStore } from "./device-store.js";

/** How long a CLI has for somebody to approve it, in seconds. */
export const DEVICE_CODE_LIFETIME = 600;
/** How often the CLI is asked to poll, in seconds. */
export const DEVICE_POLL_INTERVAL = 5;
/** How long a session minted by a device sign-in lasts: as long as a password one. */
const SESSION_SECONDS = 3600;

export const DEVICE_CLOCK = Symbol("DEVICE_CLOCK");
export type Clock = () => Date;

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceRequestView {
  userCode: string;
  clientName: string;
  createdAt: string;
  expiresAt: string;
}

/**
 * Where the web app is. The first WEB_ORIGIN entry, as the OAuth return does,
 * and the local development address when there is none. Production refuses to
 * start without WEB_ORIGIN, so the fallback never reaches a real user.
 */
export function webOrigin(): string {
  const first = (process.env.WEB_ORIGIN ?? "").split(",").map((entry) => entry.trim()).find(Boolean);
  return (first ?? "http://localhost:5173").replace(/\/+$/u, "");
}

/**
 * Browser sign-in for the CLI, the OAuth 2.0 device authorization grant
 * (RFC 8628).
 *
 * The CLI starts a request and polls. A person signed in to the web app reads
 * the short code, checks it matches the terminal, and approves. The next poll
 * gets a session token, once. That token is the one a password sign-in gets:
 * same type, same scopes, same lifetime. Approving binds the request to the
 * approver's account, and only that account can see it afterwards.
 */
@Injectable()
export class DeviceAuthorizationService {
  constructor(
    @Inject(DEVICE_AUTHORIZATION_STORE) private readonly store: DeviceAuthorizationStore,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DEVICE_CLOCK) private readonly now: Clock,
  ) {}

  async start(clientName: string): Promise<DeviceStart> {
    const now = this.now();
    // A collision on either code is vanishingly rare, and redrawing is cheaper
    // than reasoning about it. Three draws that all collide is a broken store.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const deviceCode = generateDeviceCode();
      const record: DeviceAuthorization = {
        id: uuidV7(),
        deviceCodeHash: hashDeviceCode(deviceCode),
        userCode: generateUserCode(),
        clientName: clientName.trim(),
        status: "pending",
        userId: null,
        tenantId: null,
        interval: DEVICE_POLL_INTERVAL,
        createdAt: now,
        expiresAt: new Date(now.valueOf() + DEVICE_CODE_LIFETIME * 1000),
        lastPolledAt: null,
        decidedAt: null,
      };
      if (!await this.store.insert(record, now)) continue;
      const verificationUri = `${webOrigin()}/device`;
      return {
        deviceCode,
        userCode: record.userCode,
        verificationUri,
        verificationUriComplete: `${verificationUri}?code=${encodeURIComponent(record.userCode)}`,
        expiresIn: DEVICE_CODE_LIFETIME,
        interval: DEVICE_POLL_INTERVAL,
      };
    }
    throw new Error("could not store a device authorization with unique codes");
  }

  /** What is asking to be signed in, for the page that approves it. */
  async describe(context: TenantContext, typed: string): Promise<DeviceRequestView> {
    const record = await this.answerable(context, typed);
    return {
      userCode: record.userCode,
      clientName: record.clientName,
      createdAt: record.createdAt.toISOString(),
      expiresAt: record.expiresAt.toISOString(),
    };
  }

  async decide(context: TenantContext, typed: string, approve: boolean): Promise<void> {
    const record = await this.answerable(context, typed);
    const decided = await this.store.decide(record.userCode, {
      status: approve ? "approved" : "denied",
      userId: context.userId,
      tenantId: context.tenantId,
    }, this.now());
    if (decided) return;
    // Somebody answered between the read and the write, or the clock ran out.
    // Read again to say which.
    await this.answerable(context, typed);
    throw problems.unknownUserCode();
  }

  async redeem(deviceCode: string): Promise<AuthSession> {
    const outcome = await this.store.poll(hashDeviceCode(deviceCode), this.now());
    switch (outcome.kind) {
      case "pending": throw problems.authorizationPending();
      case "slow_down": throw problems.slowDown();
      case "expired": throw problems.expiredToken();
      case "denied": throw problems.accessDenied();
      case "unknown": throw problems.invalidGrant();
      case "approved": break;
    }
    const context: TenantContext = { tenantId: outcome.tenantId, userId: outcome.userId, scopes: PASSWORD_SCOPES, authType: "browser" };
    const user = await this.auth.currentUser(context);
    const issued = this.tokens.issue({ sub: outcome.userId, tenantId: outcome.tenantId, scopes: PASSWORD_SCOPES, type: "browser" }, SESSION_SECONDS);
    return { accessToken: issued.token, expiresAt: issued.expiresAt, user };
  }

  /**
   * The request behind a typed code, if this caller may answer it.
   *
   * A code another account already answered is reported as unknown, so its
   * existence and its client name stay with that account.
   */
  private async answerable(context: TenantContext, typed: string): Promise<DeviceAuthorization> {
    if (context.authType !== "browser") throw problems.browserSessionRequired();
    const userCode = normalizeUserCode(typed);
    const record = userCode ? await this.store.findByUserCode(userCode) : null;
    if (!record) throw problems.unknownUserCode();
    if (record.status !== "pending") {
      throw record.userId === context.userId ? problems.usedUserCode() : problems.unknownUserCode();
    }
    if (record.expiresAt <= this.now()) throw problems.expiredUserCode();
    return record;
  }
}
