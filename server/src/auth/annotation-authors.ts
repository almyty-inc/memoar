import { Inject, Injectable, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import type { AnnotationAuthor } from "../../libs/canonical/src/generated.js";
import type { TenantContext } from "../archive-store.js";
import { ApiKeyEntity, AuthIdentityEntity } from "../entities.js";
import { OAUTH_CLIENT_STORE, type OAuthClientStore } from "../mcp-oauth/client-store.js";
import { OAUTH_GRANT_STORE, type OAuthGrantStore } from "../mcp-oauth/grant-store.js";
import { AuthService } from "./auth.service.js";
import { CredentialsService } from "./credentials.service.js";

/**
 * Who is writing, from the credential the request came with.
 *
 * An annotation records its author so that a note an agent left over MCP can be
 * told apart from one a person typed. The name is looked up once, when the
 * annotation is created, and stored with it: renaming a key later does not
 * rewrite who wrote last month's notes, and reading a list costs no joins.
 *
 * - A browser session is the person: their display name, or their email.
 * - An API key outside MCP is the key, by its name.
 * - MCP is an agent: the connected app's registered name for an OAuth token,
 *   the client name the handshake was given for a handshake token, and the
 *   key's name for a key sent straight to /mcp, which names no client.
 */
@Injectable()
export class AnnotationAuthors {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Optional() @Inject(DataSource) private readonly dataSource: DataSource | null = null,
    @Optional() @Inject(OAUTH_GRANT_STORE) private readonly grants: OAuthGrantStore | null = null,
    @Optional() @Inject(OAUTH_CLIENT_STORE) private readonly clients: OAuthClientStore | null = null,
  ) {}

  async of(context: TenantContext): Promise<AnnotationAuthor | undefined> {
    if (context.authType === "browser" || context.authType === "dev") return this.person(context);
    if (context.authType === "mcp") return this.mcpClient(context);
    if (context.authType === "api_key") {
      const name = await this.keyName(context);
      const id = context.credentialId ?? context.userId;
      return context.viaMcp ? { kind: "agent", id, name: name ?? "MCP client" } : { kind: "api_key", id, name: name ?? "API key" };
    }
    return undefined;
  }

  private async person(context: TenantContext): Promise<AnnotationAuthor> {
    try {
      const user = await this.auth.currentUser(context);
      return { kind: "user", id: user.id, name: user.displayName.trim() || user.email };
    } catch {
      // Development headers can name a user that has no row. The id is still who it was.
      return { kind: "user", id: context.userId, name: "Signed-in user" };
    }
  }

  private async mcpClient(context: TenantContext): Promise<AnnotationAuthor> {
    if (context.grantId) {
      const grant = await this.grants?.findGrant(context.grantId) ?? null;
      const [client] = grant && this.clients ? await this.clients.findByIds([grant.clientId]) : [];
      return { kind: "agent", id: context.grantId, name: client?.clientName ?? "Connected app" };
    }
    const name = context.clientName ?? await this.keyName(context);
    return { kind: "agent", id: context.credentialId ?? context.userId, name: name ?? "MCP client" };
  }

  /** The API key's own name. The credential id names the identity row, which shares the key's prefix. */
  private async keyName(context: TenantContext): Promise<string | null> {
    const credentialId = context.credentialId;
    if (!credentialId) return null;
    if (!this.dataSource) {
      const { items } = await this.credentials.listApiKeys(context);
      const key = items.find((item) => item.id === credentialId);
      return typeof key?.name === "string" ? key.name : null;
    }
    const identity = await this.dataSource.getRepository(AuthIdentityEntity).findOneBy({ id: credentialId, kind: "api_key" });
    if (!identity) return null;
    return this.dataSource.transaction(async (manager) => {
      await manager.query("SELECT set_config('memoar.tenant_id', $1, true)", [context.tenantId]);
      const key = await manager.getRepository(ApiKeyEntity).findOneBy({ prefix: identity.lookupKey, tenantId: context.tenantId });
      return key?.name ?? null;
    });
  }
}
