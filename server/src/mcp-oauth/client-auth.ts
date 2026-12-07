import { HttpStatus } from "@nestjs/common";

import type { OAuthClient, OAuthClientStore } from "./client-store.js";
import { sameDigest } from "./crypto.js";
import { OAuthError } from "./oauth-error.js";

/** What a token or revocation request says about who is calling. */
export interface PresentedClient {
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  /** The raw Authorization header, for client_secret_basic. */
  authorization?: string | undefined;
}

function fromBasic(header: string): { id: string; secret: string } | null {
  if (!header.startsWith("Basic ")) return null;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 0) return null;
  try {
    // RFC 6749 section 2.3.1: both halves are form-urlencoded before encoding.
    return { id: decodeURIComponent(decoded.slice(0, colon)), secret: decodeURIComponent(decoded.slice(colon + 1)) };
  } catch {
    return null;
  }
}

/**
 * Authenticates the client at the token and revocation endpoints.
 *
 * A public client (token_endpoint_auth_method none) names itself and proves
 * nothing, which is what PKCE is for. A confidential client must present its
 * secret, in the body or by HTTP Basic, whichever it registered. Accepting
 * either of the two for a confidential client costs nothing and spares a
 * connector that registered one and sends the other.
 */
export async function authenticateClient(presented: PresentedClient, clients: OAuthClientStore): Promise<OAuthClient> {
  const basic = presented.authorization ? fromBasic(presented.authorization) : null;
  const clientId = basic?.id ?? presented.clientId;
  const secret = basic?.secret ?? presented.clientSecret;
  const refuse = (description: string): OAuthError =>
    new OAuthError("invalid_client", description, HttpStatus.UNAUTHORIZED, basic !== null);
  if (!clientId) throw refuse("Client authentication failed: no client_id");
  const client = await clients.findByClientId(clientId);
  if (!client) throw refuse("Client authentication failed: unknown client");
  if (client.clientSecretHash === null) return client;
  if (!secret || !sameDigest(secret, client.clientSecretHash)) throw refuse("Client authentication failed: wrong or missing client secret");
  return client;
}
