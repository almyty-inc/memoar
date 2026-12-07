import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A random opaque value: codes, refresh tokens, client secrets and handles. */
export function opaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Digest of a high-entropy secret. These are 32 random bytes, so a plain
 * SHA-256 needs no salt and lets a row be found by its digest.
 */
export function digest(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function sameDigest(secret: string, storedDigest: string): boolean {
  const presented = Buffer.from(digest(secret), "hex");
  const stored = Buffer.from(storedDigest, "hex");
  return presented.length === stored.length && timingSafeEqual(presented, stored);
}

/** RFC 7636 section 4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/u;
/** An S256 challenge is a base64url SHA-256: 43 characters, no padding. */
const S256_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/u;

export function wellFormedChallenge(challenge: string): boolean {
  return S256_CHALLENGE.test(challenge);
}

/** Whether a verifier answers an S256 challenge (RFC 7636 section 4.6). */
export function verifierMatches(verifier: string, challenge: string): boolean {
  if (!VERIFIER.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}
