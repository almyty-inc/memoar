import { createHash, randomBytes, randomInt } from "node:crypto";

/**
 * Consonants only, without the ones people confuse when reading or typing.
 * No vowels means no words, and no 0/O or 1/I/L pairs to misread. RFC 8628
 * section 6.1 recommends this shape.
 */
const USER_CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXZ";
const USER_CODE_LENGTH = 8;

/** A code a person reads off a terminal and types into a browser, as ABCD-EFGH. */
export function generateUserCode(): string {
  let code = "";
  for (let index = 0; index < USER_CODE_LENGTH; index += 1) {
    code += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  }
  return formatUserCode(code);
}

function formatUserCode(compact: string): string {
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

/**
 * The stored form of a code as somebody typed it, or null when it cannot be one.
 *
 * Case, spaces and dashes are forgiven, because a person types this and the
 * code is only ever compared, never parsed.
 */
export function normalizeUserCode(typed: string): string | null {
  const compact = typed.toUpperCase().replace(/[\s-]/gu, "");
  if (compact.length !== USER_CODE_LENGTH) return null;
  if ([...compact].some((character) => !USER_CODE_ALPHABET.includes(character))) return null;
  return formatUserCode(compact);
}

/** The secret the CLI polls with. Long, random and never stored as it is. */
export function generateDeviceCode(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * A plain digest, not a password hash: the code is 256 random bits, so there
 * is nothing to stretch, and a deterministic digest is what makes it findable.
 */
export function hashDeviceCode(deviceCode: string): string {
  return createHash("sha256").update(deviceCode).digest("hex");
}
