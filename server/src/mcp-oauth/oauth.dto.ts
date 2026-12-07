import { plainToInstance, type ClassConstructor } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, validateSync } from "class-validator";

import { OAuthError, type OAuthErrorCode } from "./oauth-error.js";

/** Dynamic Client Registration request (RFC 7591 section 2). Unknown metadata is ignored, as the RFC requires. */
export class RegisterClientDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  redirect_uris!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  client_name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  client_uri?: string;

  @IsOptional()
  @IsIn(["none", "client_secret_post", "client_secret_basic"])
  token_endpoint_auth_method?: "none" | "client_secret_post" | "client_secret_basic";

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  grant_types?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  response_types?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  scope?: string;
}

/** The authorization request (RFC 6749 section 4.1.1, RFC 7636, RFC 8707). */
export class AuthorizeQueryDto {
  @IsString() @MaxLength(100) response_type!: string;
  @IsString() @MaxLength(200) client_id!: string;
  @IsOptional() @IsString() @MaxLength(2000) redirect_uri?: string;
  @IsOptional() @IsString() @MaxLength(200) code_challenge?: string;
  @IsOptional() @IsString() @MaxLength(20) code_challenge_method?: string;
  @IsOptional() @IsString() @MaxLength(1000) state?: string;
  @IsOptional() @IsString() @MaxLength(500) scope?: string;
  @IsOptional() @IsString() @MaxLength(2000) resource?: string;
}

/** A token request, for either grant (RFC 6749 sections 4.1.3 and 6). */
export class TokenRequestDto {
  @IsString() @MaxLength(100) grant_type!: string;
  @IsOptional() @IsString() @MaxLength(200) code?: string;
  @IsOptional() @IsString() @MaxLength(2000) redirect_uri?: string;
  @IsOptional() @IsString() @MaxLength(200) code_verifier?: string;
  @IsOptional() @IsString() @MaxLength(200) refresh_token?: string;
  @IsOptional() @IsString() @MaxLength(200) client_id?: string;
  @IsOptional() @IsString() @MaxLength(200) client_secret?: string;
  @IsOptional() @IsString() @MaxLength(2000) resource?: string;
  @IsOptional() @IsString() @MaxLength(500) scope?: string;
}

/** A revocation request (RFC 7009 section 2.1). */
export class RevokeRequestDto {
  @IsString() @MaxLength(4000) token!: string;
  @IsOptional() @IsString() @MaxLength(100) token_type_hint?: string;
  @IsOptional() @IsString() @MaxLength(200) client_id?: string;
  @IsOptional() @IsString() @MaxLength(200) client_secret?: string;
}

/** The consent page's answer. */
export class ConsentDecisionDto {
  @IsBoolean()
  approve!: boolean;
}

/**
 * Validates an OAuth request body or query against its DTO.
 *
 * The global ValidationPipe refuses unknown fields, which is right for our own
 * API and wrong here: RFC 6749 and RFC 7591 both say a server ignores
 * parameters it does not understand, and connectors send several. Unknown
 * fields are stripped instead, and a failure is reported as an OAuth error.
 */
export function parseOAuthInput<T extends object>(type: ClassConstructor<T>, raw: unknown, code: OAuthErrorCode): T {
  const plain = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
  const instance = plainToInstance(type, plain, { enableImplicitConversion: false });
  const errors = validateSync(instance, { whitelist: true, forbidNonWhitelisted: false });
  if (errors.length > 0) {
    const fields = errors.map((error) => error.property).join(", ");
    throw new OAuthError(code, `Invalid or missing parameters: ${fields}`);
  }
  return instance;
}
