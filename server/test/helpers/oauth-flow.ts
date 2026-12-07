import { createHash, randomBytes } from "node:crypto";
import { expect } from "vitest";

import { str, type TestApi } from "./http-app.js";

/** The MCP resource every test asks for: the default MEMOAR_PUBLIC_URL plus /v1/mcp. */
export const RESOURCE = "http://localhost:4000/v1/mcp";
export const REDIRECT_URI = "https://connector.example/oauth/callback";

export interface Pkce { verifier: string; challenge: string }

export function pkce(): Pkce {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export interface JsonResult { status: number; body: Record<string, unknown>; headers: Headers }

/** A raw request to the app root, outside the helper's /v1 shortcut. */
export async function raw(api: TestApi, method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}): Promise<JsonResult> {
  const response = await fetch(`${api.baseUrl}${path}`, { method, redirect: "manual", ...init });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? JSON.parse(text) as Record<string, unknown> : {};
  } catch {
    body = { text };
  }
  return { status: response.status, body, headers: response.headers };
}

export function form(values: Record<string, string>): { body: string; headers: Record<string, string> } {
  return { body: new URLSearchParams(values).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } };
}

export interface RegisteredClient { clientId: string; clientSecret?: string }

export async function registerClient(api: TestApi, metadata: Record<string, unknown> = {}): Promise<RegisteredClient> {
  const response = await raw(api, "POST", "/v1/oauth/register", {
    body: JSON.stringify({ client_name: "Test Connector", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none", ...metadata }),
    headers: { "content-type": "application/json" },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const secret = response.body.client_secret;
  return { clientId: String(response.body.client_id), ...(typeof secret === "string" ? { clientSecret: secret } : {}) };
}

/** Starts an authorization and returns the Location header. */
export async function authorize(api: TestApi, params: Record<string, string>): Promise<URL> {
  const query = new URLSearchParams(params).toString();
  const response = await fetch(`${api.baseUrl}/v1/oauth/authorize?${query}`, { redirect: "manual" });
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location")!);
}

export function authorizeParams(client: RegisteredClient, challenge: Pkce, extra: Record<string, string> = {}): Record<string, string> {
  return {
    response_type: "code", client_id: client.clientId, redirect_uri: REDIRECT_URI, code_challenge: challenge.challenge,
    code_challenge_method: "S256", state: "state-123", scope: "mcp:use archive:write", resource: RESOURCE, ...extra,
  };
}

/** Runs authorize and the consent page's approval. Returns the code the client receives. */
export async function approvedCode(api: TestApi, client: RegisteredClient, challenge: Pkce): Promise<string> {
  const consent = await authorize(api, authorizeParams(client, challenge));
  const handle = consent.searchParams.get("request")!;
  const decision = await api.request("POST", `/oauth/requests/${handle}/decision`, { body: { approve: true } });
  expect(decision.status).toBe(200);
  const redirect = new URL(str(decision.body, "redirectTo"));
  return redirect.searchParams.get("code")!;
}

export async function exchange(api: TestApi, values: Record<string, string>): Promise<JsonResult> {
  return raw(api, "POST", "/v1/oauth/token", form(values));
}

/** A connected client holding fresh tokens. */
export async function connect(api: TestApi): Promise<{ client: RegisteredClient; access: string; refresh: string }> {
  const client = await registerClient(api);
  const challenge = pkce();
  const code = await approvedCode(api, client, challenge);
  const tokens = await exchange(api, {
    grant_type: "authorization_code", code, code_verifier: challenge.verifier, client_id: client.clientId,
    redirect_uri: REDIRECT_URI, resource: RESOURCE,
  });
  expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
  return { client, access: String(tokens.body.access_token), refresh: String(tokens.body.refresh_token) };
}

/** An MCP initialize at a path, with a bearer token. Returns the status and challenge header. */
export async function initialize(api: TestApi, path: string, headers: Record<string, string>): Promise<{ status: number; challenge: string | null }> {
  const response = await fetch(`${api.baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "connector", version: "1" } },
    }),
  });
  await response.text();
  return { status: response.status, challenge: response.headers.get("www-authenticate") };
}
