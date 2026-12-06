import { BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, HttpStatus, NotFoundException } from "@nestjs/common";

/**
 * The problem documents a device sign-in answers with.
 *
 * The codes on the token endpoint are RFC 8628's own, so a client written
 * against the RFC reads them. The statuses are this API's: a status that says
 * what happened, where the RFC answers 400 for everything.
 */
function problem(status: number, code: string, title: string, detail?: string): Record<string, unknown> {
  return { type: `https://memoar.dev/problems/${code.replaceAll("_", "-")}`, title, status, code, ...(detail ? { detail } : {}) };
}

/** 428: the browser has not answered yet. Poll again after the interval. */
export function authorizationPending(): HttpException {
  return new HttpException(
    problem(HttpStatus.PRECONDITION_REQUIRED, "authorization_pending", "The sign-in has not been approved yet"),
    HttpStatus.PRECONDITION_REQUIRED,
  );
}

/** 429: polled faster than the interval. Wait five seconds longer from now on. */
export function slowDown(): HttpException {
  return new HttpException(
    problem(HttpStatus.TOO_MANY_REQUESTS, "slow_down", "Polling too often", "Add five seconds to the polling interval."),
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** 410: the codes ran out before the sign-in was approved. */
export function expiredToken(): GoneException {
  return new GoneException(problem(HttpStatus.GONE, "expired_token", "The sign-in code expired", "Start the sign-in again."));
}

/** 403: the browser said no. */
export function accessDenied(): ForbiddenException {
  return new ForbiddenException(problem(HttpStatus.FORBIDDEN, "access_denied", "The sign-in was denied"));
}

/** 400: no such device code, or its token was already handed out. */
export function invalidGrant(): BadRequestException {
  return new BadRequestException(problem(HttpStatus.BAD_REQUEST, "invalid_grant", "Unknown or already used device code"));
}

/** 404: a user code nobody issued, or one another account already answered. */
export function unknownUserCode(): NotFoundException {
  return new NotFoundException(problem(HttpStatus.NOT_FOUND, "device_code_unknown", "No sign-in is waiting for that code"));
}

/** 404 as well: the code existed, and its ten minutes are up. */
export function expiredUserCode(): NotFoundException {
  return new NotFoundException(problem(HttpStatus.NOT_FOUND, "device_code_expired", "That code has expired"));
}

/** 409: this account already answered this code. */
export function usedUserCode(): ConflictException {
  return new ConflictException(problem(HttpStatus.CONFLICT, "device_code_used", "That code has already been answered"));
}

/**
 * 403: only a signed-in browser may answer. An API key that could approve a
 * device sign-in would trade itself for a full session, which is more than any
 * key is given.
 */
export function browserSessionRequired(): ForbiddenException {
  return new ForbiddenException(problem(HttpStatus.FORBIDDEN, "browser_session_required", "A device sign-in is answered from a signed-in browser"));
}
