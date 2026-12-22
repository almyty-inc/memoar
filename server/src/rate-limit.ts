import { CallHandler, CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, NestInterceptor, SetMetadata } from "@nestjs/common";
import { Observable, catchError, throwError } from "rxjs";
import { Reflector } from "@nestjs/core";

import { rateLimitRejections } from "./metrics/metrics.registry.js";
import { Redis } from "ioredis";
import type { Request, Response } from "express";

export interface RateLimit {
  /** Requests allowed inside the window. */
  readonly limit: number;
  /** Window length in seconds. */
  readonly windowSeconds: number;
}

export const RATE_LIMIT_KEY = "memoar:rate-limit";

/** Names the budget a route draws from. */
export type BudgetName = "default" | "credential" | "device" | "refresh" | "public" | "registration";

/** Puts a route on a named budget rather than the default one. */
export const Throttle = (budget: BudgetName) => SetMetadata(RATE_LIMIT_KEY, budget);

export const CREDENTIAL_LIMIT: BudgetName = "credential";

/**
 * Starting a device sign-in. Every request counts, because every one writes a
 * row and nothing about it can fail the way a wrong password does.
 */
export const DEVICE_LIMIT: BudgetName = "device";

/**
 * Renewing a browser sign-in. Counted per request and per address like device
 * sign-in: the request names no account to count failures against, and a
 * browser refreshes about once an hour per tab, so 30 in five minutes is far
 * more than anybody needs.
 */
export const REFRESH_LIMIT: BudgetName = "refresh";

/** Public session pages: read by anyone, signed out, per address. */
export const PUBLIC_LIMIT: BudgetName = "public";

/**
 * Registering an OAuth client for remote MCP (RFC 7591). Unauthenticated and
 * every call writes a row, so every call counts per address. Generous, because
 * a hosted connector such as claude.ai registers from a few shared addresses
 * on behalf of everybody who adds memoar.
 */
export const REGISTRATION_LIMIT: BudgetName = "registration";

function budgetFromEnv(name: string, fallback: RateLimit): RateLimit {
  const raw = process.env[name];
  if (!raw) return fallback;
  const [limit, windowSeconds] = raw.split("/", 2).map((part) => Number(part.trim()));
  if (!Number.isFinite(limit) || limit! <= 0) return fallback;
  return { limit: limit!, windowSeconds: Number.isFinite(windowSeconds) && windowSeconds! > 0 ? windowSeconds! : fallback.windowSeconds };
}

/**
 * Credential endpoints get a much smaller budget than ordinary reads: they are
 * unauthenticated, so the only thing standing between an attacker and every
 * password they care to try is how fast they may ask.
 *
 * Read per request rather than at import, so the value an operator sets is the
 * value in force. Computing these once at module load also made them
 * unsettable by anything that configures the process after it is imported.
 * Tunable as "limit/windowSeconds": the right numbers depend on how a
 * deployment is fronted and how many people share an address.
 */
function budgetFor(name: BudgetName): RateLimit {
  if (name === "credential") return budgetFromEnv("MEMOAR_CREDENTIAL_RATE_LIMIT", { limit: 10, windowSeconds: 300 });
  if (name === "device") return budgetFromEnv("MEMOAR_DEVICE_RATE_LIMIT", { limit: 20, windowSeconds: 300 });
  if (name === "refresh") return budgetFromEnv("MEMOAR_REFRESH_RATE_LIMIT", { limit: 30, windowSeconds: 300 });
  if (name === "public") return budgetFromEnv("MEMOAR_PUBLIC_RATE_LIMIT", { limit: 60, windowSeconds: 60 });
  if (name === "registration") return budgetFromEnv("MEMOAR_REGISTRATION_RATE_LIMIT", { limit: 30, windowSeconds: 600 });
  return budgetFromEnv("MEMOAR_RATE_LIMIT", { limit: 300, windowSeconds: 60 });
}

/** Counts requests per caller per window, sharing the count across instances. */
export interface RateLimitStore {
  hit(key: string, windowSeconds: number): Promise<number>;
  /** Reads a count without spending from it. */
  peek(key: string, windowSeconds: number): Promise<number>;
}

/**
 * Redis-backed so a limit means the same thing however many instances are
 * running. A per-process counter would multiply every budget by the instance
 * count, which is the same as having no limit at all once the service scales.
 */
export class RedisRateLimitStore implements RateLimitStore {
  constructor(private readonly redis: Redis) {}

  // A crash between INCR and EXPIRE used to leave a permanent lockout.
  // Set a deadline atomically, repairing old counters on either operation.
  // Never extend a live window, including on a rejected request.
  private async count(key: string, seconds: number, operation: "INCR" | "GET"): Promise<number> {
    const value = await this.redis.eval(`
      local count = redis.call(ARGV[1], KEYS[1])
      if count and redis.call('TTL', KEYS[1]) == -1 then
        redis.call('EXPIRE', KEYS[1], ARGV[2])
      end
      return tonumber(count) or 0
    `, 1, key, operation, seconds);
    return Number(value);
  }

  hit(key: string, windowSeconds: number): Promise<number> {
    return this.count(key, windowSeconds, "INCR");
  }

  peek(key: string, windowSeconds: number): Promise<number> {
    return this.count(key, windowSeconds, "GET");
  }
}

/** Used when no Redis is configured, which is development and tests. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; expiresAt: number }>();

  hit(key: string, windowSeconds: number): Promise<number> {
    const now = Date.now();
    const existing = this.windows.get(key);
    if (!existing || existing.expiresAt <= now) {
      this.windows.set(key, { count: 1, expiresAt: now + windowSeconds * 1000 });
      // Bounded so a long-running process cannot accumulate one entry per
      // caller for the life of the service.
      if (this.windows.size > 10_000) {
        for (const [candidate, window] of this.windows) {
          if (window.expiresAt <= now) this.windows.delete(candidate);
        }
      }
      return Promise.resolve(1);
    }
    existing.count += 1;
    return Promise.resolve(existing.count);
  }

  peek(key: string): Promise<number> {
    const window = this.windows.get(key);
    return Promise.resolve(!window || window.expiresAt <= Date.now() ? 0 : window.count);
  }
}

/**
 * The account a credential request is aimed at, so guessing is counted per
 * account rather than per address. Counting only by address locks out everyone
 * behind a shared one the moment a single person mistypes a password.
 */
function credentialSubject(request: Request): string {
  const body = (request as { body?: { email?: unknown; machineId?: unknown } }).body;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : null;
  if (email) return `email:${email}`;
  const machineId = typeof body?.machineId === "string" ? body.machineId : null;
  if (machineId) return `machine:${machineId}`;
  const account = bearerSubject(request);
  return account ? `account:${account}` : "anonymous";
}

/**
 * The account a signed-in credential request is made as, for a route whose
 * body names no account (changing a password).
 *
 * Without this every such request counted against one shared "anonymous"
 * budget, so one person guessing locked everybody out. The subject is read
 * from the bearer token unverified, because this guard runs before the auth
 * guard. That is safe in both directions. Failures are recorded only by the
 * interceptor, which runs after the auth guard has verified that same token,
 * so a forged subject can never add to anybody's count. And a forged token is
 * refused by the auth guard whatever its subject, so it cannot buy a fresh
 * budget either.
 */
function bearerSubject(request: Request): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
  const payload = header.slice("Bearer ".length).split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: unknown };
    return typeof claims.sub === "string" ? claims.sub : null;
  } catch {
    return null;
  }
}

/**
 * Identifies the caller.
 *
 * An authenticated caller is counted by tenant, so one tenant cannot exhaust
 * another's budget from a shared address. Everyone else is counted by client
 * address, which is what an unauthenticated endpoint has to work with.
 */
function callerKey(request: Request): string {
  const tenant = (request as { tenantContext?: { tenantId?: string } }).tenantContext?.tenantId;
  if (tenant) return `tenant:${tenant}`;
  // request.ip, never the forwarded header directly: Express only reads that
  // header when the deployment says a proxy is in front of it. Reading it
  // regardless let anyone claim a new address per attempt, and a limit a caller
  // can opt out of by setting a header is not a limit.
  return `ip:${request.ip ?? "unknown"}`;
}

/**
 * Key under which failed credential attempts against one account are counted.
 *
 * Deliberately free of the caller's address. Including it partitioned the
 * budget per source, so ten guesses per address against one account meant a
 * thousand addresses bought ten thousand guesses — the distributed case this
 * limit exists for. The budget belongs to the account being guessed at, and
 * one account is one budget however many places the guesses come from.
 */
export function credentialFailureKey(request: Request): string {
  const pattern = (request as { route?: { path?: string } }).route?.path ?? request.path;
  return `${RATE_LIMIT_KEY}:failed:${pattern}:${credentialSubject(request)}`;
}

function tooMany(response: Response, windowSeconds: number): HttpException {
  response.setHeader("Retry-After", windowSeconds);
  return new HttpException({
    type: "https://memoar.dev/problems/rate-limited",
    title: "Too many requests",
    status: HttpStatus.TOO_MANY_REQUESTS,
    detail: `Try again in ${windowSeconds} seconds.`,
  }, HttpStatus.TOO_MANY_REQUESTS);
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly store: RateLimitStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const name = this.reflector.getAllAndOverride<BudgetName>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]) ?? "default";
    // Every route gets the ordinary budget, which is about the volume one
    // caller may generate. The credential budget is a different question — how
    // often somebody may be *wrong* about an account — and is checked below
    // against failures rather than against requests, so signing in successfully
    // as often as you like costs nothing.
    const flood = budgetFor("default");

    // The route pattern, not the concrete path, so a per-session URL cannot be
    // used to mint a fresh budget for every request.
    const pattern = (request as { route?: { path?: string } }).route?.path ?? request.path;
    const route = `${request.method}:${pattern}`;
    const count = await this.store.hit(`${RATE_LIMIT_KEY}:${route}:${callerKey(request)}`, flood.windowSeconds);

    response.setHeader("RateLimit-Limit", flood.limit);
    response.setHeader("RateLimit-Remaining", Math.max(0, flood.limit - count));
    if (count > flood.limit) {
      rateLimitRejections.inc({ limit: "flood" });
      throw tooMany(response, flood.windowSeconds);
    }

    // Every request counts against these, by address: a device sign-in or an
    // OAuth client registration writes a row each time, and a refresh or a
    // public page read names no account.
    if (name === "device" || name === "refresh" || name === "public" || name === "registration") {
      const budget = budgetFor(name);
      const started = await this.store.hit(`${RATE_LIMIT_KEY}:${name}:${callerKey(request)}`, budget.windowSeconds);
      if (started <= budget.limit) return true;
      response.setHeader("RateLimit-Limit", budget.limit);
      response.setHeader("RateLimit-Remaining", 0);
      rateLimitRejections.inc({ limit: name });
      throw tooMany(response, budget.windowSeconds);
    }
    if (name !== "credential") return true;
    const budget = budgetFor("credential");

    // Guessing is measured in failures, not in requests. Counting every attempt
    // locks out the person who signs in repeatedly for legitimate reasons while
    // barely inconveniencing an attacker, who only needs one success anyway.
    const failures = await this.store.peek(credentialFailureKey(request), budget.windowSeconds);
    if (failures >= budget.limit) {
      // Describe the budget that actually refused, not the flood budget.
      response.setHeader("RateLimit-Limit", budget.limit);
      response.setHeader("RateLimit-Remaining", 0);
      // Separate from the flood label: a rising credential count is somebody
      // working through passwords, which is a different alarm from a client
      // that is merely too busy.
      rateLimitRejections.inc({ limit: "credential" });
      throw tooMany(response, budget.windowSeconds);
    }
    return true;
  }
}

/**
 * Records a failed credential attempt.
 *
 * The guard refuses once too many attempts against one account have failed, so
 * something has to notice the failures. A successful sign-in costs nothing,
 * which is what keeps the limit from punishing the person who signs in often.
 */
/** The statuses that mean a credential was offered and refused. */
const REJECTED_CREDENTIAL: readonly number[] = [HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN];

@Injectable()
export class CredentialFailureInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly store: RateLimitStore,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const name = this.reflector.getAllAndOverride<BudgetName>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (context.getType() !== "http" || name !== "credential") return next.handle();

    const request = context.switchToHttp().getRequest<Request>();
    const window = budgetFor("credential").windowSeconds;
    return next.handle().pipe(
      catchError((error: unknown) => {
        const status = error instanceof HttpException ? error.getStatus() : 0;
        // Only a rejected credential counts. A malformed body is the caller
        // getting the shape wrong, not an attempt at somebody's account.
        if (REJECTED_CREDENTIAL.includes(status)) {
          // Recorded beside the response rather than in front of it, so the
          // caller is not made to wait on the store — but the rejection has to
          // be caught. An unhandled rejection is fatal under Node's default, so
          // a store that was briefly unreachable during a failed sign-in took
          // the whole process down: one Redis blip, at exactly the moment
          // somebody is guessing passwords, and the API stops answering anyone.
          // An unrecorded failure is the right cost; a crash is not.
          void this.store.hit(credentialFailureKey(request), window).catch(() => undefined);
        }
        return throwError(() => error);
      }),
    );
  }
}
