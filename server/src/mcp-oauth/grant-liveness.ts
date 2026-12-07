import type { TokenClaims } from "../auth/types.js";
import type { OAuthGrantStore } from "./grant-store.js";
import { acceptedResource } from "./resources.js";

/**
 * Whether an OAuth access token still counts.
 *
 * It must be bound to this MCP server (its audience), and the connected app it
 * was issued to must still be live and still belong to the account the token
 * names. Revoking the app in Settings therefore ends its access tokens on
 * their next use, not when they expire. A use is recorded as the app's
 * "last used" time.
 */
export async function grantTokenLive(claims: TokenClaims, grants: OAuthGrantStore): Promise<boolean> {
  if (!claims.grantId || !claims.aud || acceptedResource(claims.aud) === null) return false;
  const grant = await grants.findGrant(claims.grantId);
  if (!grant || grant.revokedAt !== null) return false;
  if (grant.userId !== claims.sub || grant.tenantId !== claims.tenantId) return false;
  await grants.touchGrant(grant.id, new Date());
  return true;
}
