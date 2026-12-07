import { ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Response } from "express";

import { ProblemFilter } from "../observability.js";

/** The error codes RFC 6749, RFC 7591, RFC 7009 and RFC 8707 define for these endpoints. */
export type OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "unsupported_response_type"
  | "unsupported_token_type"
  | "invalid_scope"
  | "invalid_target"
  | "access_denied"
  | "invalid_redirect_uri"
  | "invalid_client_metadata";

/**
 * An error in the shape OAuth clients parse: `{ error, error_description }`.
 *
 * The rest of the API answers with problem documents, which no OAuth client
 * reads. These endpoints are called by connectors we did not write, so they
 * answer in the format the RFCs fix.
 */
export class OAuthError extends HttpException {
  constructor(
    readonly code: OAuthErrorCode,
    readonly description: string,
    status: number = HttpStatus.BAD_REQUEST,
    /** Set for a failed HTTP Basic client authentication (RFC 6749 section 5.2). */
    readonly basicChallenge = false,
  ) {
    super({ error: code, error_description: description }, status);
  }
}

/** Writes OAuthError as RFC 6749 JSON and hands anything else to the problem filter. */
@Catch()
export class OAuthErrorFilter implements ExceptionFilter {
  private readonly problems = new ProblemFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    if (!(exception instanceof OAuthError) || host.getType() !== "http") {
      this.problems.catch(exception, host);
      return;
    }
    const response = host.switchToHttp().getResponse<Response>();
    if (exception.basicChallenge) response.setHeader("WWW-Authenticate", 'Basic realm="memoar"');
    response.setHeader("Cache-Control", "no-store");
    response.status(exception.getStatus()).json({ error: exception.code, error_description: exception.description });
  }
}
