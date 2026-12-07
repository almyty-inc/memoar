import { Inject, Injectable } from "@nestjs/common";

import type { TenantContext } from "../archive-store.js";
import { OAUTH_CLIENT_STORE, type OAuthClientStore } from "./client-store.js";
import * as problems from "./consent-problems.js";
import { OAUTH_GRANT_STORE, type OAuthGrantStore } from "./grant-store.js";

/** One connected app as Settings lists it. */
export interface ConnectedApp {
  id: string;
  clientName: string;
  clientUri: string | null;
  scopes: string[];
  connectedAt: string;
  lastUsedAt: string | null;
}

/** The "Connected apps" section of Settings: which MCP clients hold access, and revoking them. */
@Injectable()
export class ConnectedAppsService {
  constructor(
    @Inject(OAUTH_GRANT_STORE) private readonly grants: OAuthGrantStore,
    @Inject(OAUTH_CLIENT_STORE) private readonly clients: OAuthClientStore,
  ) {}

  async list(context: TenantContext): Promise<{ items: ConnectedApp[] }> {
    if (context.authType !== "browser") throw problems.browserSessionRequired();
    const grants = await this.grants.listLive(context.userId, context.tenantId);
    const clients = new Map((await this.clients.findByIds([...new Set(grants.map((grant) => grant.clientId))]))
      .map((client) => [client.id, client]));
    return {
      items: grants.map((grant) => ({
        id: grant.id,
        clientName: clients.get(grant.clientId)?.clientName ?? "Unknown app",
        clientUri: clients.get(grant.clientId)?.clientUri ?? null,
        scopes: grant.scopes,
        connectedAt: grant.createdAt.toISOString(),
        lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
      })),
    };
  }

  /** Ends every access and refresh token of the app at once. */
  async revoke(context: TenantContext, grantId: string): Promise<void> {
    if (context.authType !== "browser") throw problems.browserSessionRequired();
    const revoked = await this.grants.revokeGrant(grantId, new Date(), { userId: context.userId, tenantId: context.tenantId });
    if (!revoked) throw problems.grantUnknown();
  }
}
