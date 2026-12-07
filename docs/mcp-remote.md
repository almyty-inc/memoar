# Connecting memoar to claude.ai, ChatGPT and other MCP clients

Add memoar as a remote MCP connector with one URL, then approve it in the browser. No API key is copied anywhere.

```
https://api.memoar.dev/v1/mcp
```

The same endpoint also answers at `https://api.memoar.dev/mcp`. A self-hosted archive uses its own API origin (`MEMOAR_PUBLIC_URL`) in place of `https://api.memoar.dev`.

## What happens when you connect

1. The client calls the URL, gets `401` with a `WWW-Authenticate` header, and reads the Protected Resource Metadata it names.
2. It reads memoar's authorization server metadata at `/.well-known/oauth-authorization-server` and registers itself (Dynamic Client Registration).
3. Your browser opens memoar's consent page at `app.memoar.dev/oauth/consent`. Sign in if asked. The page shows the app's name, the host the answer goes to, and what it may do:
   - read your archived sessions and memory files (`mcp:use`)
   - save notes, annotations and collections (`archive:write`)
4. Approve, and the browser returns to the app. Deny, and the app is told you declined.

The app then holds an access token that lasts an hour and opens the MCP endpoint only, plus a refresh token that rotates on every use and lasts 30 days unused. A refresh token used twice disconnects the app, because one of the two holders is not the app.

## Claude (claude.ai and Claude Desktop)

1. Open **Customize > Connectors**.
2. Click **+ Add**, then **Add custom connector**.
3. Enter `https://api.memoar.dev/v1/mcp` and click **Continue**.
4. Check the name (memoar).
5. Under **Sign-in method**, choose **OAuth**. For the client option, choose **Automatic registration (DCR)**. memoar does not support Client ID Metadata Documents yet, so the CIMD option will not work.
6. Click **Add**, then **Connect**, and approve memoar in the browser tab that opens.

To use it in a chat, click **+** at the lower left, open **Connectors**, and turn memoar on.

On Team and Enterprise plans an owner adds the connector under **Organization settings > Connectors** (**Add > Custom > Web**), and each member then clicks **Connect** under **Customize > Connectors** and approves it for their own archive.

## ChatGPT

Custom MCP servers need developer mode or a plan that allows them. On Pro, ChatGPT limits custom servers to read and fetch tools. On Business, Enterprise and Edu, admins and owners create them.

1. Go to **Plugins**, select **+**, and choose **Add custom MCP server**.
2. Enter the name `memoar`.
3. Under **Connection**, enter `https://api.memoar.dev/v1/mcp`.
4. Under authentication, choose **OAuth**. ChatGPT registers itself through the metadata memoar publishes.
5. Acknowledge the risk warning and select **Create as a plugin**. Approve memoar in the browser when asked.
6. Install the plugin, start a new conversation, and type `@` to select memoar.

On the older Apps path the steps are **Settings > Apps > Create**, the same URL, OAuth, **Scan Tools**, approve, then **Create**.

## Other MCP clients

Any client that implements the MCP authorization specification (2025-06-18 or 2025-11-25) connects the same way: give it the URL and choose OAuth. What memoar publishes:

| Document or endpoint | URL |
| --- | --- |
| Protected Resource Metadata | `https://api.memoar.dev/.well-known/oauth-protected-resource/v1/mcp` |
| Authorization server metadata | `https://api.memoar.dev/.well-known/oauth-authorization-server` |
| Registration (RFC 7591) | `https://api.memoar.dev/v1/oauth/register` |
| Authorization | `https://api.memoar.dev/v1/oauth/authorize` |
| Token | `https://api.memoar.dev/v1/oauth/token` |
| Revocation (RFC 7009) | `https://api.memoar.dev/v1/oauth/revoke` |

Requirements a client must meet:

- PKCE with `S256`. Other methods are refused.
- Redirect URIs use `https`, or `http` to `localhost`, `127.0.0.1` or `[::1]` (any port).
- The `resource` parameter (RFC 8707), when sent, names `https://api.memoar.dev/v1/mcp`, `https://api.memoar.dev/mcp` or the origin. Tokens are bound to it.
- Scopes are `mcp:use` and `archive:write`. `offline_access` is accepted and has no effect.

Clients that cannot do OAuth keep using an API key with `mcp:use` in the `X-Memoar-Key` header, as described in [mcp.md](mcp.md). That path is unchanged.

## Disconnecting an app

Open **Settings > Connected apps** in the web app. Each approval is listed with its name, when it connected and when it was last used. **Revoke** ends its access at once: its access token stops working on the next call and its refresh token is refused.

## Operating notes

- Registration is open and rate limited per address with `MEMOAR_REGISTRATION_RATE_LIMIT` (default `30/600`, 30 per ten minutes). Hosted connectors register from a few shared addresses, so raise it if registrations from them are refused.
- The issuer and resource URLs come from `MEMOAR_PUBLIC_URL`, and the consent page from the first `WEB_ORIGIN` entry. Both must be the public addresses.
- The tables are `oauth_clients`, `oauth_authorizations`, `oauth_grants` and `oauth_refresh_tokens` (migration `1700000029000-McpOAuth`).
