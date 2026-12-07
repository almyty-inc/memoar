import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";

import type { TenantContext } from "../archive-store.js";
import { RequireScopes, Tenant } from "../auth/decorators.js";
import { OAuthAuthorizationService, type ConsentView } from "./authorization.service.js";
import { ConnectedAppsService, type ConnectedApp } from "./connected-apps.service.js";
import { ConsentDecisionDto } from "./oauth.dto.js";

/**
 * What the web app calls: the consent page, and Connected apps in Settings.
 *
 * No scope at the guard. The services ask for a browser session, which holds
 * every scope there is, and say so in words: an API key or an MCP token must
 * not approve a new app or revoke one.
 */
@Controller("oauth")
@RequireScopes()
export class OAuthConsentController {
  constructor(
    private readonly authorization: OAuthAuthorizationService,
    private readonly apps: ConnectedAppsService,
  ) {}

  @Get("requests/:handle")
  describe(@Tenant() context: TenantContext, @Param("handle") handle: string): Promise<ConsentView> {
    return this.authorization.describe(context, handle);
  }

  @Post("requests/:handle/decision")
  @HttpCode(200)
  decide(
    @Tenant() context: TenantContext,
    @Param("handle") handle: string,
    @Body() body: ConsentDecisionDto,
  ): Promise<{ redirectTo: string }> {
    return this.authorization.decide(context, handle, body.approve);
  }

  @Get("apps")
  list(@Tenant() context: TenantContext): Promise<{ items: ConnectedApp[] }> {
    return this.apps.list(context);
  }

  @Delete("apps/:appId")
  @HttpCode(204)
  revoke(@Tenant() context: TenantContext, @Param("appId", new ParseUUIDPipe()) appId: string): Promise<void> {
    return this.apps.revoke(context, appId);
  }
}
