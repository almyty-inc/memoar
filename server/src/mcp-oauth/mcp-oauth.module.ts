import { Module } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AuthModule } from "../auth.module.js";
import {
  MemoryOAuthAuthorizationStore, OAUTH_AUTHORIZATION_STORE, PostgresOAuthAuthorizationStore, type OAuthAuthorizationStore,
} from "./authorization-store.js";
import { OAuthAuthorizationService } from "./authorization.service.js";
import { MemoryOAuthClientStore, OAUTH_CLIENT_STORE, PostgresOAuthClientStore, type OAuthClientStore } from "./client-store.js";
import { ConnectedAppsService } from "./connected-apps.service.js";
import { OAuthConsentController } from "./consent.controller.js";
import { OAuthMetadataController } from "./metadata.controller.js";
import { OAuthController } from "./oauth.controller.js";
import { ClientRegistrationService } from "./registration.service.js";
import { OAuthTokenService } from "./token.service.js";

/**
 * OAuth 2.1 for the remote MCP endpoint (MCP authorization spec 2025-11-25):
 * discovery metadata, dynamic client registration, the authorization code
 * flow with PKCE and a consent page in the web app, rotating refresh tokens,
 * and Connected apps in Settings. API keys keep working on /mcp unchanged.
 *
 * The grant store comes from AuthModule, which checks every OAuth token
 * against its grant.
 */
@Module({
  imports: [AuthModule],
  controllers: [OAuthMetadataController, OAuthController, OAuthConsentController],
  providers: [
    ClientRegistrationService,
    OAuthAuthorizationService,
    OAuthTokenService,
    ConnectedAppsService,
    {
      provide: OAUTH_CLIENT_STORE,
      inject: [DataSource],
      useFactory: (dataSource: DataSource | null): OAuthClientStore =>
        dataSource ? new PostgresOAuthClientStore(dataSource) : new MemoryOAuthClientStore(),
    },
    {
      provide: OAUTH_AUTHORIZATION_STORE,
      inject: [DataSource],
      useFactory: (dataSource: DataSource | null): OAuthAuthorizationStore =>
        dataSource ? new PostgresOAuthAuthorizationStore(dataSource) : new MemoryOAuthAuthorizationStore(),
    },
  ],
})
export class McpOAuthModule {}
