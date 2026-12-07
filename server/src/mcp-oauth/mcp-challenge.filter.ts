import { ArgumentsHost, Catch, type ExceptionFilter, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import type { Request, Response } from "express";

import { ProblemFilter } from "../observability.js";
import { bearerChallenge } from "./resources.js";

/**
 * Adds the WWW-Authenticate challenge to a refused MCP request.
 *
 * This header is how an MCP client discovers that the endpoint takes OAuth and
 * where to read about it (MCP authorization spec, RFC 9728 section 5.1).
 * Without it a connector sees a bare 401 and gives up. The body stays the
 * problem document every other route answers with.
 */
@Catch()
export class McpChallengeFilter implements ExceptionFilter {
  private readonly problems = new ProblemFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() === "http") {
      const request = host.switchToHttp().getRequest<Request>();
      const response = host.switchToHttp().getResponse<Response>();
      const presented = typeof request.headers.authorization === "string" || typeof request.headers["x-memoar-key"] === "string";
      if (exception instanceof UnauthorizedException) {
        response.setHeader("WWW-Authenticate", bearerChallenge(request.originalUrl, presented ? "invalid_token" : undefined));
      } else if (exception instanceof ForbiddenException && presented) {
        response.setHeader("WWW-Authenticate", bearerChallenge(request.originalUrl, "insufficient_scope"));
      }
    }
    this.problems.catch(exception, host);
  }
}
