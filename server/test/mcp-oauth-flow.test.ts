import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TokenService } from "../src/auth/tokens.js";
import { startTestApi, str, type TestApi } from "./helpers/http-app.js";
import {
  approvedCode, authorize, authorizeParams, connect, exchange, initialize, pkce, raw, registerClient, REDIRECT_URI, RESOURCE,
} from "./helpers/oauth-flow.js";

/**
 * The authorization code flow a connector runs, end to end over HTTP: the
 * consent page's two answers, PKCE, single-use codes, audience binding,
 * refresh rotation with reuse detection, and revoking from Settings.
 */
let api: TestApi;

beforeAll(async () => { api = await startTestApi(); }, 30_000);
afterAll(async () => { if (api) await api.close(); });

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe("authorize and consent", () => {
  it("sends the browser to the consent page, which shows who is asking", async () => {
    const client = await registerClient(api, { client_name: "Claude", client_uri: "https://claude.ai" });
    const consent = await authorize(api, authorizeParams(client, pkce()));
    expect(`${consent.origin}${consent.pathname}`).toBe("http://localhost:5173/oauth/consent");
    const view = await api.request("GET", `/oauth/requests/${consent.searchParams.get("request")!}`);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      clientName: "Claude", clientUri: "https://claude.ai", redirectHost: "connector.example", scopes: ["mcp:use", "archive:write"],
    });
  });

  it("returns the code with state and issuer on approval", async () => {
    const client = await registerClient(api);
    const consent = await authorize(api, authorizeParams(client, pkce()));
    const decision = await api.request("POST", `/oauth/requests/${consent.searchParams.get("request")!}/decision`, { body: { approve: true } });
    const redirect = new URL(str(decision.body, "redirectTo"));
    expect(`${redirect.origin}${redirect.pathname}`).toBe(REDIRECT_URI);
    expect(redirect.searchParams.get("state")).toBe("state-123");
    expect(redirect.searchParams.get("iss")).toBe("http://localhost:4000");
    expect(redirect.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it("sends access_denied back when the person declines, and the request cannot be answered twice", async () => {
    const client = await registerClient(api);
    const handle = (await authorize(api, authorizeParams(client, pkce()))).searchParams.get("request")!;
    const denied = await api.request("POST", `/oauth/requests/${handle}/decision`, { body: { approve: false } });
    const redirect = new URL(str(denied.body, "redirectTo"));
    expect(redirect.searchParams.get("error")).toBe("access_denied");
    expect(redirect.searchParams.get("code")).toBeNull();
    const again = await api.request("POST", `/oauth/requests/${handle}/decision`, { body: { approve: true } });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("oauth_request_used");
  });

  it("asks for a browser session, not an API key", async () => {
    const client = await registerClient(api);
    const handle = (await authorize(api, authorizeParams(client, pkce()))).searchParams.get("request")!;
    const key = await api.request("POST", "/auth/api-keys", { body: { name: "k", scopes: ["archive:read"] } });
    const response = await api.request("GET", `/oauth/requests/${handle}`, { token: null, headers: { "x-memoar-key": str(key.body, "secret") } });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("browser_session_required");
    expect((await api.request("GET", "/oauth/requests/no-such-request")).body.code).toBe("oauth_request_unknown");
  });

  it("refuses an unknown client or redirect URI without redirecting", async () => {
    const unknown = await raw(api, "GET", "/v1/oauth/authorize?response_type=code&client_id=mcp_nobody");
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe("invalid_client");
    const client = await registerClient(api);
    const query = new URLSearchParams(authorizeParams(client, pkce(), { redirect_uri: "https://evil.example/cb" }));
    const wrongRedirect = await raw(api, "GET", `/v1/oauth/authorize?${query.toString()}`);
    expect(wrongRedirect.status).toBe(400);
    expect(wrongRedirect.body.error).toBe("invalid_request");
  });

  it("accepts offline_access, which claude.ai and ChatGPT ask for, without granting anything for it", async () => {
    const client = await registerClient(api, { scope: "mcp:use offline_access" });
    const consent = await authorize(api, authorizeParams(client, pkce(), { scope: "mcp:use offline_access" }));
    const view = await api.request("GET", `/oauth/requests/${consent.searchParams.get("request")!}`);
    expect(view.body.scopes).toEqual(["mcp:use"]);
    const metadata = await raw(api, "GET", "/.well-known/oauth-authorization-server");
    expect(metadata.body.scopes_supported).toContain("offline_access");
  });

  it("requires S256 PKCE and a resource this server protects", async () => {
    const client = await registerClient(api);
    const cases: [Record<string, string>, string][] = [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: "" }, "invalid_request"],
      [{ resource: "https://evil.example/mcp" }, "invalid_target"],
      [{ scope: "keys:write" }, "invalid_scope"],
      [{ response_type: "token" }, "unsupported_response_type"],
    ];
    for (const [override, error] of cases) {
      const redirect = await authorize(api, authorizeParams(client, pkce(), override));
      expect(redirect.searchParams.get("error"), JSON.stringify(override)).toBe(error);
      expect(redirect.searchParams.get("state")).toBe("state-123");
    }
  });
});

describe("the token endpoint", () => {
  it("rejects a wrong code verifier", async () => {
    const client = await registerClient(api);
    const code = await approvedCode(api, client, pkce());
    const response = await exchange(api, { grant_type: "authorization_code", code, code_verifier: pkce().verifier, client_id: client.clientId });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: "invalid_grant", error_description: "PKCE verification failed" });
  });

  it("issues an audience-bound mcp token that opens MCP and nothing else", async () => {
    const { access } = await connect(api);
    expect((await initialize(api, "/v1/mcp", bearer(access))).status).toBe(200);
    expect((await initialize(api, "/mcp", bearer(access))).status).toBe(200);
    expect((await api.request("GET", "/sessions", { token: access })).status).toBe(403);
  });

  it("spends a code once, and a replay revokes what it granted", async () => {
    const client = await registerClient(api);
    const challenge = pkce();
    const code = await approvedCode(api, client, challenge);
    const values = { grant_type: "authorization_code", code, code_verifier: challenge.verifier, client_id: client.clientId };
    const first = await exchange(api, values);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "mcp:use archive:write" });
    const replay = await exchange(api, values);
    expect(replay.body.error).toBe("invalid_grant");
    expect((await initialize(api, "/v1/mcp", bearer(String(first.body.access_token)))).status).toBe(401);
  });

  it("refuses a token for another resource, and a token minted for one", async () => {
    const client = await registerClient(api);
    const challenge = pkce();
    const code = await approvedCode(api, client, challenge);
    const response = await exchange(api, {
      grant_type: "authorization_code", code, code_verifier: challenge.verifier, client_id: client.clientId, resource: "https://other.example/mcp",
    });
    expect(response.body.error).toBe("invalid_target");

    const { access } = await connect(api);
    const claims = api.app.get(TokenService).verify(access)!;
    const foreign = api.app.get(TokenService).issue({
      sub: claims.sub, tenantId: claims.tenantId, scopes: claims.scopes, type: "mcp", grantId: claims.grantId!, aud: "https://other.example/mcp",
    }, 600);
    expect((await initialize(api, "/v1/mcp", bearer(foreign.token))).status).toBe(401);
  });

  it("authenticates a confidential client by its secret", async () => {
    const client = await registerClient(api, { token_endpoint_auth_method: "client_secret_basic" });
    const challenge = pkce();
    const code = await approvedCode(api, client, challenge);
    const values = { grant_type: "authorization_code", code, code_verifier: challenge.verifier, redirect_uri: REDIRECT_URI, resource: RESOURCE };
    const missing = await exchange(api, { ...values, client_id: client.clientId });
    expect(missing.status).toBe(401);
    expect(missing.body.error).toBe("invalid_client");
    const basic = Buffer.from(`${client.clientId}:${client.clientSecret!}`).toString("base64");
    const response = await raw(api, "POST", "/v1/oauth/token", {
      body: new URLSearchParams(values).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  });

  it("rotates refresh tokens and revokes the grant when a retired one comes back", async () => {
    const { client, refresh } = await connect(api);
    const rotated = await exchange(api, { grant_type: "refresh_token", refresh_token: refresh, client_id: client.clientId });
    expect(rotated.status).toBe(200);
    const successor = String(rotated.body.refresh_token);
    expect(successor).not.toBe(refresh);
    expect((await initialize(api, "/v1/mcp", bearer(String(rotated.body.access_token)))).status).toBe(200);

    const reused = await exchange(api, { grant_type: "refresh_token", refresh_token: refresh, client_id: client.clientId });
    expect(reused.body.error).toBe("invalid_grant");
    const afterReuse = await exchange(api, { grant_type: "refresh_token", refresh_token: successor, client_id: client.clientId });
    expect(afterReuse.body.error).toBe("invalid_grant");
    expect((await initialize(api, "/v1/mcp", bearer(String(rotated.body.access_token)))).status).toBe(401);
  });

  it("lets a refresh narrow scopes but not widen them, and ignores another client's token", async () => {
    const { client, refresh } = await connect(api);
    const other = await registerClient(api);
    const stolen = await exchange(api, { grant_type: "refresh_token", refresh_token: refresh, client_id: other.clientId });
    expect(stolen.body.error).toBe("invalid_grant");
    const narrowed = await exchange(api, { grant_type: "refresh_token", refresh_token: refresh, client_id: client.clientId, scope: "mcp:use" });
    expect(narrowed.status, "the other client's attempt must not have spent it").toBe(200);
    expect(narrowed.body.scope).toBe("mcp:use");
  });

  it("refuses an unsupported grant type", async () => {
    const response = await exchange(api, { grant_type: "client_credentials", client_id: "x" });
    expect(response.body.error).toBe("unsupported_grant_type");
  });
});

describe("connected apps", () => {
  it("lists an app and revoking it ends its access and refresh tokens", async () => {
    const { client, access, refresh } = await connect(api);
    await initialize(api, "/v1/mcp", bearer(access));
    const listed = await api.request("GET", "/oauth/apps");
    const items = listed.body.items as { id: string; clientName: string; lastUsedAt: string | null; connectedAt: string }[];
    const app = items.find((item) => item.clientName === "Test Connector" && item.lastUsedAt !== null);
    expect(app?.connectedAt).toBeDefined();

    expect((await api.request("DELETE", `/oauth/apps/${app!.id}`)).status).toBe(204);
    expect((await initialize(api, "/v1/mcp", bearer(access))).status).toBe(401);
    const refreshed = await exchange(api, { grant_type: "refresh_token", refresh_token: refresh, client_id: client.clientId });
    expect(refreshed.body.error).toBe("invalid_grant");
    expect(((await api.request("GET", "/oauth/apps")).body.items as { id: string }[]).map((item) => item.id)).not.toContain(app!.id);
    expect((await api.request("DELETE", `/oauth/apps/${app!.id}`)).status).toBe(404);
  });

  it("is revocable by the client itself (RFC 7009)", async () => {
    const { client, access, refresh } = await connect(api);
    const response = await raw(api, "POST", "/v1/oauth/revoke", {
      body: new URLSearchParams({ token: refresh, client_id: client.clientId }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(response.status).toBe(200);
    expect((await initialize(api, "/v1/mcp", bearer(access))).status).toBe(401);
  });

  it("cannot be listed with an MCP token", async () => {
    const { access } = await connect(api);
    expect((await api.request("GET", "/oauth/apps", { token: access })).status).toBe(403);
  });
});
