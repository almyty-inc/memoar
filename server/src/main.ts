import "reflect-metadata";
import { RequestMethod, ValidationPipe, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { json, raw, type Express } from "express";
import type { ServerResponse } from "node:http";
import { DataSource, IsNull } from "typeorm";
import { AppModule } from "./app.module.js";
import { AuthIdentityEntity } from "./entities.js";
import { errorAggregator, persistErrors } from "./errors/error-aggregator.js";
import { corsFor, mcpPathAlias } from "./mcp-oauth/http-setup.js";
import { WELL_KNOWN_ROUTES } from "./mcp-oauth/metadata.controller.js";
import { assertNoPublishedAccountPasswords, assertProductionCredentials, assertTenantIsolationEnforced, type RuntimeRole } from "./startup-checks.js";

/**
 * How many proxies sit in front of this process.
 *
 * Express works out the client address from X-Forwarded-For only when it is
 * told to trust a proxy, and it trusts exactly as many hops as it is told. That
 * matters because the header is written by whoever sends the request: trusting
 * it blindly hands every caller a free choice of identity, and anything keyed
 * to the caller — the rate limit above all — is then no limit at all, since a
 * new address for each attempt buys a new budget for each attempt.
 *
 * The default is to trust nothing, which is right for a process reached
 * directly. A deployment behind one load balancer sets this to 1.
 */
function trustedProxyHops(): number {
  const raw = Number(process.env.MEMOAR_TRUSTED_PROXY_HOPS ?? 0);
  return Number.isInteger(raw) && raw >= 0 ? raw : 0;
}

/**
 * The largest artifact the archive accepts, in bytes.
 *
 * Mirrors MAX_ARTIFACT_BYTES in the capture agent (agent/crates/memoar-daemon).
 * The two must agree: whichever is smaller is the real limit, and the client
 * cannot tell "too big for this archive" from "we broke" unless the number it
 * checked against is the number the server enforces.
 */
export const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;

export function configureApp(app: INestApplication): void {
  // Express falls back to the socket address when the hop count is 0, so an
  // untrusted deployment ignores the header entirely.
  (app.getHttpAdapter().getInstance() as Express).set("trust proxy", trustedProxyHops());
  /*
    256 MiB, which is what the capture agent already believes: its
    MAX_ARTIFACT_BYTES is 256 MiB and it refuses anything larger before it ever
    sends. The default here was 64 MiB, so an artifact between the two was one
    the agent queued, uploaded and had refused — with, until the problem
    document was fixed, an "internal_error" body that gave it nothing to act on.
    Two ceilings means one of them rejects what the other would take.

    The ingress in front of this has a third, and it is not in this repository:
    it must be at least this value or it refuses the upload before the API ever
    sees it. .env.example says so next to the variable.
  */
  app.use("/v1/ingest/artifacts", raw({
    type: "application/octet-stream",
    limit: Number(process.env.MEMOAR_MAX_ARTIFACT_BYTES ?? MAX_ARTIFACT_BYTES),
  }));
  /*
    A manifest is metadata, not payload, but a batch of 256 artifacts with real
    capture paths in it is larger than body-parser's 100kb default — and the
    failure surfaced as an unhandled 500 "internal error", so a client had no
    way to learn that its batch was simply too big to describe.
  */
  app.use(json({ limit: process.env.MEMOAR_MAX_MANIFEST_BYTES ?? "8mb" }));
  // /v1/mcp is the same endpoint as /mcp. See mcp-oauth/http-setup.ts.
  app.use(mcpPathAlias);
  // Request bodies are validated against the DTO declared on each handler.
  // forbidNonWhitelisted keeps unknown fields from silently reaching services.
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
  }));
  app.setGlobalPrefix("v1", {
    exclude: [
      { path: "health", method: RequestMethod.GET },
      { path: "openapi.json", method: RequestMethod.GET },
      { path: "mcp", method: RequestMethod.ALL },
      // OAuth discovery for remote MCP is looked up at the origin root.
      ...WELL_KNOWN_ROUTES,
    ],
  });
  // CORS fails closed everywhere. `origin: true` reflects whatever Origin the
  // caller sends, which with credentials enabled lets any site on the internet
  // make authenticated requests on a user's behalf.
  //
  // Unconfigured means the local web app.s own addresses and nothing else, so
  // forgetting WEB_ORIGIN costs a developer a clear CORS error rather than
  // costing everyone else their archive.
  //
  // An empty or whitespace WEB_ORIGIN parses to an empty list, which is not
  // the same as unset and must not be treated as "allow nothing" by accident.
  const configured = (process.env.WEB_ORIGIN ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  if (process.env.NODE_ENV === "production" && configured.length === 0) {
    throw new Error("WEB_ORIGIN is required in production: refusing to serve a browser app from an unnamed origin");
  }
  // The OAuth and MCP routes alone answer any origin, without credentials:
  // browser-based MCP clients run on origins nobody can list in advance.
  app.enableCors(corsFor(configured.length > 0 ? configured : LOCAL_ORIGINS));

  // Set on every response. The API serves JSON to a browser app, so the
  // headers that matter are the ones stopping a response being reinterpreted:
  // sniffed as another content type, framed by another site, or leaking the
  // path a user was on to a third party.
  app.use((_request: unknown, response: ServerResponse, next: () => void) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cross-Origin-Resource-Policy", "same-site");
    response.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    if (process.env.NODE_ENV === "production") {
      response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });
  app.enableShutdownHooks();
}

/** The connection's own role and the two attributes that switch RLS off. */
export async function runtimeRole(dataSource: DataSource): Promise<RuntimeRole | null> {
  const rows: { rolname: string; rolsuper: boolean; rolbypassrls: boolean }[] = await dataSource.query(
    "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
  );
  const row = rows[0];
  return row ? { name: row.rolname, superuser: row.rolsuper, bypassRls: row.rolbypassrls } : null;
}

/**
 * Where the web app runs when nobody has said otherwise.
 *
 * Both spellings of localhost and both dev ports, because a browser treats them
 * as different origins and a developer should not have to know that.
 */
export const LOCAL_ORIGINS = [
  "http://localhost:5173", "http://127.0.0.1:5173",
  "http://localhost:4173", "http://127.0.0.1:4173",
];

export async function bootstrap(): Promise<void> {
  // Before anything listens: a service that boots and then fails on somebody's
  // request has already announced it is up.
  assertProductionCredentials();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  // An archive upgraded from an earlier build can still hold an account that
  // build created with a published password, so this is asked of the database
  // rather than of the environment.
  const dataSource: DataSource | null = app.get(DataSource, { strict: false });
  if (dataSource) {
    // Before anything else asked of the database: whether the role it answers
    // as is one the tenant policies apply to at all.
    await assertTenantIsolationEnforced(() => runtimeRole(dataSource));
    await assertNoPublishedAccountPasswords(async (email) =>
      dataSource.getRepository(AuthIdentityEntity).findOneBy({ kind: "password", lookupKey: email, revokedAt: IsNull() }));
  }
  configureApp(app);
  // Failure counts carry across a restart, so "this has happened 4,000 times
  // since Tuesday" survives the deploy that was made because of it.
  const stopPersistingErrors = persistErrors(errorAggregator);
  process.once("SIGTERM", stopPersistingErrors);
  process.once("SIGINT", stopPersistingErrors);
  await app.listen(Number(process.env.PORT ?? 4000), "0.0.0.0");
}