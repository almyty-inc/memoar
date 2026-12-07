import { Body, Controller, Get, Header, Headers, HttpCode, Post, Query, Redirect, UseFilters } from "@nestjs/common";

import { Public } from "../auth/decorators.js";
import { REGISTRATION_LIMIT, Throttle } from "../rate-limit.js";
import { OAuthAuthorizationService } from "./authorization.service.js";
import { OAuthErrorFilter } from "./oauth-error.js";
import { AuthorizeQueryDto, parseOAuthInput, RegisterClientDto, RevokeRequestDto, TokenRequestDto } from "./oauth.dto.js";
import { ClientRegistrationService } from "./registration.service.js";
import { OAuthTokenService, type TokenResponse } from "./token.service.js";

/**
 * The OAuth 2.1 endpoints MCP clients call: registration, authorization,
 * token and revocation.
 *
 * Bodies and queries are typed as plain records and validated with
 * `parseOAuthInput`, not by the global ValidationPipe, which would refuse the
 * extra parameters connectors send and answer in a shape they cannot read.
 * Errors are RFC 6749 JSON; see OAuthErrorFilter.
 */
@Controller("oauth")
@Public()
@UseFilters(OAuthErrorFilter)
export class OAuthController {
  constructor(
    private readonly registration: ClientRegistrationService,
    private readonly authorization: OAuthAuthorizationService,
    private readonly tokens: OAuthTokenService,
  ) {}

  @Post("register")
  @HttpCode(201)
  @Throttle(REGISTRATION_LIMIT)
  @Header("Cache-Control", "no-store")
  register(@Body() body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.registration.register(parseOAuthInput(RegisterClientDto, body, "invalid_client_metadata"));
  }

  /** Sends the browser to the consent page, or back to the client with an error. */
  @Get("authorize")
  @Redirect()
  async authorize(@Query() query: Record<string, unknown>): Promise<{ url: string; statusCode: number }> {
    const url = await this.authorization.authorize(parseOAuthInput(AuthorizeQueryDto, query, "invalid_request"));
    return { url, statusCode: 302 };
  }

  @Post("token")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  token(@Body() body: Record<string, unknown>, @Headers("authorization") authorization?: string): Promise<TokenResponse> {
    return this.tokens.token(parseOAuthInput(TokenRequestDto, body, "invalid_request"), authorization);
  }

  @Post("revoke")
  @HttpCode(200)
  async revoke(@Body() body: Record<string, unknown>, @Headers("authorization") authorization?: string): Promise<Record<string, never>> {
    await this.tokens.revoke(parseOAuthInput(RevokeRequestDto, body, "invalid_request"), authorization);
    return {};
  }
}
