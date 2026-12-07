import { Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from "@nestjs/core";
import { Redis } from "ioredis";
import { DataSource } from "typeorm";
import { AuthController, AuthGuard, AuthService, TokenService } from "./auth.js";
import { MemoryOAuthGrantStore, OAUTH_GRANT_STORE, type OAuthGrantStore } from "./mcp-oauth/grant-store.js";
import { PostgresOAuthGrantStore } from "./mcp-oauth/grant-store.postgres.js";
import { MemoryOAuthClientStore, OAUTH_CLIENT_STORE, PostgresOAuthClientStore, type OAuthClientStore } from "./mcp-oauth/client-store.js";
import { AnnotationAuthors } from "./auth/annotation-authors.js";
import { BrowserSessionService } from "./auth/browser-sessions.js";
import { CredentialsService } from "./auth/credentials.service.js";
import { RefreshTokenService } from "./auth/refresh-tokens.service.js";
import { CredentialFailureInterceptor, MemoryRateLimitStore, RateLimitGuard, RedisRateLimitStore, type RateLimitStore } from "./rate-limit.js";

export const RATE_LIMIT_STORE = Symbol("RATE_LIMIT_STORE");

@Module({
  controllers: [AuthController],
  providers: [
    TokenService,
    BrowserSessionService,
    CredentialsService,
    RefreshTokenService,
    {
      // Here rather than in McpOAuthModule: every OAuth token is checked
      // against its grant by AuthService, and that module imports this one.
      provide: OAUTH_GRANT_STORE,
      inject: [DataSource],
      useFactory: (dataSource: DataSource | null): OAuthGrantStore =>
        dataSource ? new PostgresOAuthGrantStore(dataSource) : new MemoryOAuthGrantStore(),
    },
    {
      // Here for the same reason: an annotation's author names the connected app.
      provide: OAUTH_CLIENT_STORE,
      inject: [DataSource],
      useFactory: (dataSource: DataSource | null): OAuthClientStore =>
        dataSource ? new PostgresOAuthClientStore(dataSource) : new MemoryOAuthClientStore(),
    },
    AuthService,
    AnnotationAuthors,
    AuthGuard,
    {
      provide: RATE_LIMIT_STORE,
      useFactory: (): RateLimitStore => {
        const redisUrl = process.env.REDIS_URL;
        if (redisUrl) return new RedisRateLimitStore(new Redis(redisUrl, { maxRetriesPerRequest: 1 }));
        // A per-process counter multiplies every budget by the instance count,
        // which is no limit at all once the service runs on more than one.
        if (process.env.NODE_ENV === "production") {
          throw new Error("REDIS_URL is required in production: an in-process rate limit does not hold across instances");
        }
        return new MemoryRateLimitStore();
      },
    },
    {
      // Ordered before the auth guard so an unauthenticated flood is refused
      // without the cost of verifying a token it was never going to have.
      provide: APP_GUARD,
      useFactory: (reflector: Reflector, store: RateLimitStore) => new RateLimitGuard(reflector, store),
      inject: [Reflector, RATE_LIMIT_STORE],
    },
    { provide: APP_GUARD, useExisting: AuthGuard },
    {
      provide: APP_INTERCEPTOR,
      useFactory: (reflector: Reflector, store: RateLimitStore) => new CredentialFailureInterceptor(reflector, store),
      inject: [Reflector, RATE_LIMIT_STORE],
    },
  ],
  // CredentialsService for MachinesModule: deregistering a machine revokes its tokens.
  exports: [TokenService, AuthService, AuthGuard, CredentialsService, OAUTH_GRANT_STORE, OAUTH_CLIENT_STORE, AnnotationAuthors],
})
export class AuthModule {}
