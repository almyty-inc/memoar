/**
 * Whether a matched value is a secret or only stands where one would.
 *
 * The catalogue's generic rules match on shape: a key word, a separator and a
 * value. In coding-agent transcripts most such lines are code and docs, not
 * credentials: `apiKey: string`, `password=$DB_PASSWORD`, `token: <token>`,
 * `postgres://postgres:postgres@localhost`. Production held 9,246 credential
 * and 3,875 connection string findings across 321 sessions, nearly all of
 * them these. A rule that names a check here keeps a match only when its value
 * passes it.
 *
 * The capture agent holds the same checks in
 * `agent/crates/memoar-daemon/src/secret_value.rs`, and the shared corpus in
 * `server/test/fixtures/secret-scanner/corpus.json` holds both to them. Every
 * test here is on code points and ASCII classes, so the two agree on any input.
 */
export type ValueCheck = "assigned" | "url-password";

/** Words that mark a value as a stand-in. Matched anywhere in the value, ignoring case. */
const PLACEHOLDER_WORDS = [
  "xxxx", "example", "placeholder", "changeme", "change_me", "change-me", "your", "redacted",
  "dummy", "sample", "replace", "password", "passwd", "secret", "insert", "todo",
];

/** Fragments of code, templates and elisions that no secret contains. */
const CODE_FRAGMENTS = ["://", "(", ")", "<", ">", "${", "{{", "}}", "***", "...", "…"];

/** A first character that makes the value a reference, a path or a mask. */
const REFERENCE_STARTS = "$%<{(@&*!#~/.`?";

/** A key ending in one of these names something about a secret, not the secret. */
const DESCRIPTIVE_KEY_ENDINGS = [
  "path", "file", "filename", "dir", "name", "env", "var", "ref", "url", "uri", "length", "len",
  "field", "type", "header", "hint", "label", "prompt", "policy", "enabled", "scan", "count", "mode",
];

/** Passwords that are a local default, not a credential worth hiding. */
const DEV_PASSWORDS = new Set([
  "password", "pass", "passwd", "pwd", "secret", "changeme", "example", "postgres", "root", "admin",
  "guest", "test", "dev", "local", "localhost", "mysql", "redis", "user", "username", "default",
]);

const isDigit = (c: string) => c >= "0" && c <= "9";
const isLower = (c: string) => c >= "a" && c <= "z";
const isUpper = (c: string) => c >= "A" && c <= "Z";
const isLetter = (c: string) => isLower(c) || isUpper(c);
/** ASCII only, as Rust's `to_ascii_lowercase`, so both sides fold the same letters. */
const asciiLower = (text: string) => text.replace(/[A-Z]/gu, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** Any value at all: an `xxxxx` run or the word "example" is a documentation key. */
export function isPlaceholderSecret(secret: string): boolean {
  const lower = asciiLower(secret);
  return lower.includes("xxxxx") || lower.includes("example");
}

/** Twelve or more characters with both cases and a digit: a JWT segment, not a name. */
function looksRandom(part: string): boolean {
  const chars = [...part];
  return chars.length >= 12 && chars.some(isUpper) && chars.some(isLower) && chars.some(isDigit);
}

/** `os.environ`, `settings.api_key`, `this.token`: a dotted path of identifiers. */
function isDottedIdentifier(value: string): boolean {
  const parts = value.split(".");
  if (parts.length < 2) return false;
  return parts.every((part) => part.length > 0 && (isLetter(part[0]!) || part[0] === "_")
    && [...part].every((c) => isLetter(c) || isDigit(c) || c === "_") && !looksRandom(part));
}

/** `DB_PASSWORD`, `OPENAI_API_KEY_2`: the name of a variable. */
function isEnvName(value: string): boolean {
  return isUpper(value[0]!) && value.includes("_") && [...value].every((c) => isUpper(c) || isDigit(c) || c === "_");
}

/** `tls-cert`, `memoar-api-tls-2024`, `db_secret_v2`: lowercase words joined by separators. */
function isWordList(value: string): boolean {
  const parts = value.split(/[-_.]/u);
  if (parts.length < 2) return false;
  return parts.every((part) => {
    if (part.length === 0) return false;
    let index = 0;
    while (index < part.length && isLower(part[index]!)) index += 1;
    return part.length - index <= 4 && [...part.slice(index)].every(isDigit);
  });
}

/**
 * Letters only, which is a word or an identifier unless it is long and mixed
 * the way a random token is: both cases throughout, never a long lowercase run.
 */
function isRandomLetters(value: string): boolean {
  const letters = [...value].filter(isLetter);
  const upper = letters.filter(isUpper).length;
  const lower = letters.length - upper;
  let run = 0;
  let longest = 0;
  for (const c of value) {
    run = isLower(c) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return value.length >= 20 && upper >= 4 && lower >= 4 && longest <= 4;
}

function assignedValue(value: string, key: string | undefined): boolean {
  const chars = [...value];
  if (chars.length < 8) return false;
  if (key) {
    const normalized = asciiLower(key).replace(/[^a-z0-9]/gu, "");
    if (DESCRIPTIVE_KEY_ENDINGS.some((ending) => normalized.endsWith(ending))) return false;
  }
  if (REFERENCE_STARTS.includes(chars[0]!)) return false;
  if (CODE_FRAGMENTS.some((fragment) => value.includes(fragment))) return false;
  const lower = asciiLower(value);
  if (PLACEHOLDER_WORDS.some((word) => lower.includes(word))) return false;
  if (chars.every(isDigit)) return false;
  if (isDottedIdentifier(value) || isEnvName(value) || isWordList(value)) return false;
  if (chars.every((c) => isLetter(c) || c === "_" || c === "-" || c === ".") && !isRandomLetters(value)) return false;
  return new Set(chars).size >= 6;
}

function urlPassword(password: string, user: string | undefined): boolean {
  const chars = [...password];
  if (chars.length < 4) return false;
  const lower = asciiLower(password);
  if (user !== undefined && lower === asciiLower(user)) return false;
  if ("$%<{*".includes(chars[0]!)) return false;
  if (["${", "{{", "<", ">", "***", "xxxx", "...", "…", "your", "example", "placeholder"].some((fragment) => lower.includes(fragment))) return false;
  if (DEV_PASSWORDS.has(lower)) return false;
  return !(chars.length <= 5 && chars.every(isDigit));
}

/** Whether a match stays a finding, given the rule's check, its secret and the key or user it names. */
export function acceptsValue(check: ValueCheck | undefined, secret: string, context?: string): boolean {
  if (isPlaceholderSecret(secret)) return false;
  if (check === "assigned") return assignedValue(secret, context);
  if (check === "url-password") return urlPassword(secret, context);
  return true;
}
