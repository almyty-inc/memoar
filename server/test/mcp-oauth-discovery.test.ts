import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestApi, str, type TestApi } from "./helpers/http-app.js";
import { initialize, raw, registerClient, REDIRECT_URI } from "./helpers/oauth-flow.js";

/**
 * How an MCP client finds out memoar takes OAuth, and registers itself.
 *
 * These pin the discovery chain the MCP authorization spec (2025-11-25)
 * prescribes: a 401 that names Protected Resource Metadata, that document
 * naming the authorization server, and the server's own metadata naming its
 * endpoints. Then Dynamic Client Registration, and the API-key path that must
 * not change.
 */
let api: TestApi;

beforeAll(async () => { api = await startTestApi(); }, 30_000);
afterAll(async () => { if (api) await api.close(); });

describe("discovery", () => {
  it("challenges an anonymous MCP request with the metadata for the path it used", async () => {
    const versioned = await initialize(api, "/v1/mcp", {});
    expect(versioned.status).toBe(401);
    expect(versioned.challenge).toBe(
      'Bearer resource_metadata="http://localhost:4000/.well-known/oauth-protected-resource/v1/mcp", scope="mcp:use archive:write"',
    );
    const root = await initialize(api, "/mcp", { authorization: "Bearer not-a-token" });
    expect(root.status).toBe(401);
    expect(root.challenge).toContain('error="invalid_token"');
    expect(root.challenge).toContain("/.well-known/oauth-protected-resource/mcp\"");
  });

  it("serves Protected Resource Metadata for each MCP path, and the documented one at the root", async () => {
    const rootDocument = await raw(api, "GET", "/.well-known/oauth-protected-resource");
    expect(rootDocument.status).toBe(200);
    expect(rootDocument.body).toMatchObject({
      resource: "http://localhost:4000/v1/mcp",
      authorization_servers: ["http://localhost:4000"],
      scopes_supported: ["mcp:use", "archive:write"],
      bearer_methods_supported: ["header"],
    });
    expect((await raw(api, "GET", "/.well-known/oauth-protected-resource/mcp")).body.resource).toBe("http://localhost:4000/mcp");
    expect((await raw(api, "GET", "/.well-known/oauth-protected-resource/v1/mcp")).body.resource).toBe("http://localhost:4000/v1/mcp");
  });

  it("serves Authorization Server Metadata that requires S256 PKCE", async () => {
    const metadata = await raw(api, "GET", "/.well-known/oauth-authorization-server");
    expect(metadata.status).toBe(200);
    expect(metadata.body).toMatchObject({
      issuer: "http://localhost:4000",
      authorization_endpoint: "http://localhost:4000/v1/oauth/authorize",
      token_endpoint: "http://localhost:4000/v1/oauth/token",
      registration_endpoint: "http://localhost:4000/v1/oauth/register",
      revocation_endpoint: "http://localhost:4000/v1/oauth/revoke",
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      response_types_supported: ["code"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("answers any origin on the discovery and token routes, without credentials", async () => {
    const metadata = await raw(api, "GET", "/.well-known/oauth-authorization-server", { headers: { origin: "https://claude.ai" } });
    expect(metadata.headers.get("access-control-allow-origin")).toBe("*");
    expect(metadata.headers.get("access-control-allow-credentials")).toBeNull();
    const preflight = await raw(api, "OPTIONS", "/v1/oauth/token", {
      headers: { origin: "https://inspector.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    const challenge = await raw(api, "POST", "/v1/mcp", { headers: { origin: "https://inspector.example" } });
    expect(challenge.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
  });

  it("keeps the rest of the API closed to other origins", async () => {
    const sessions = await raw(api, "GET", "/v1/sessions", { headers: { origin: "https://claude.ai", authorization: `Bearer ${api.token}` } });
    expect(sessions.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("API keys on the MCP endpoint", () => {
  it("still open /mcp and /v1/mcp with x-memoar-key, and are never challenged", async () => {
    const created = await api.request("POST", "/auth/api-keys", { body: { name: "mcp key", scopes: ["mcp:use", "archive:read"] } });
    const secret = str(created.body, "secret");
    for (const path of ["/mcp", "/v1/mcp"]) {
      const result = await initialize(api, path, { "x-memoar-key": secret });
      expect(result.status, path).toBe(200);
      expect(result.challenge).toBeNull();
    }
  });

  it("leaves the other /v1/mcp routes where they were", async () => {
    expect((await api.request("GET", "/mcp/status")).status).toBe(200);
  });
});

describe("dynamic client registration", () => {
  const register = (body: unknown) => raw(api, "POST", "/v1/oauth/register", {
    body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });

  it("registers a public client without a secret, ignoring metadata it does not know", async () => {
    const response = await register({
      client_name: "Claude", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], software_statement_extra: "ignored",
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.body).toMatchObject({ client_name: "Claude", token_endpoint_auth_method: "none", redirect_uris: [REDIRECT_URI] });
    expect(response.body.client_id).toMatch(/^mcp_/u);
    expect(response.body.client_secret).toBeUndefined();
  });

  it("issues a secret to a confidential client", async () => {
    const client = await registerClient(api, { token_endpoint_auth_method: "client_secret_post" });
    expect(client.clientSecret).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it("accepts http only for localhost", async () => {
    expect((await register({ redirect_uris: ["http://localhost:8976/callback"] })).status).toBe(201);
    expect((await register({ redirect_uris: ["http://127.0.0.1/callback"] })).status).toBe(201);
    for (const uri of ["http://connector.example/callback", "myapp://callback", "https://a.example/cb#fragment", "not a uri"]) {
      const response = await register({ redirect_uris: [uri] });
      expect(response.status, uri).toBe(400);
      expect(response.body.error).toBe("invalid_redirect_uri");
    }
  });

  it("refuses malformed metadata with an OAuth error", async () => {
    for (const body of [{}, { redirect_uris: [] }, { redirect_uris: "https://a.example" },
      { redirect_uris: [REDIRECT_URI], grant_types: ["client_credentials"] },
      { redirect_uris: [REDIRECT_URI], response_types: ["token"] },
      { redirect_uris: [REDIRECT_URI], scope: "keys:write" },
      { redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "private_key_jwt" }]) {
      const response = await register(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.error, JSON.stringify(body)).toBe("invalid_client_metadata");
      expect(typeof response.body.error_description).toBe("string");
    }
  });

  it("is rate limited per address", async () => {
    const previous = process.env.MEMOAR_REGISTRATION_RATE_LIMIT;
    process.env.MEMOAR_REGISTRATION_RATE_LIMIT = "1/600";
    try {
      const response = await register({ redirect_uris: [REDIRECT_URI] });
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("600");
    } finally {
      process.env.MEMOAR_REGISTRATION_RATE_LIMIT = previous;
    }
  });
});
