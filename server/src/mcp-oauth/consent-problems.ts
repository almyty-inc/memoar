import { ConflictException, ForbiddenException, GoneException, HttpStatus, NotFoundException } from "@nestjs/common";

/**
 * The problems the consent page and Settings can be shown. These answer the
 * web app, which reads problem documents, not OAuth error JSON.
 */
function problem(status: number, code: string, detail: string): Record<string, unknown> {
  return { type: `https://memoar.dev/problems/${code.replaceAll("_", "-")}`, title: detail, status, code, detail };
}

export function requestUnknown(): NotFoundException {
  return new NotFoundException(problem(HttpStatus.NOT_FOUND, "oauth_request_unknown", "No app is waiting for approval at this address"));
}

export function requestExpired(): GoneException {
  return new GoneException(problem(HttpStatus.GONE, "oauth_request_expired", "This approval request has expired. Start connecting again from the app"));
}

export function requestUsed(): ConflictException {
  return new ConflictException(problem(HttpStatus.CONFLICT, "oauth_request_used", "This approval request was already answered"));
}

export function grantUnknown(): NotFoundException {
  return new NotFoundException(problem(HttpStatus.NOT_FOUND, "oauth_grant_unknown", "No connected app has this id"));
}

/**
 * Approving an app, and managing connected apps, happen in a signed-in browser.
 * An API key or an MCP token must not be able to grant itself a new app.
 */
export function browserSessionRequired(): ForbiddenException {
  return new ForbiddenException(problem(HttpStatus.FORBIDDEN, "browser_session_required", "Connected apps are managed from a signed-in browser"));
}
