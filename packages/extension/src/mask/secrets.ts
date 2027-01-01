/**
 * Credential masking with the shared secret catalogue.
 *
 * The rules and value checks are the archive's own files, which are held to
 * `server/test/fixtures/secret-scanner/catalogue.json` and `corpus.json`, the
 * same fixtures the capture agent's `secret_catalogue.rs` is held to. The
 * masking loop is the capture agent's `mask_secrets`: every rule in order over
 * the text the rule before left, only the `secret` group replaced, with the
 * agent's markers.
 */
import { compileRule, SECRET_CATALOGUE, type SecretCatalogueKind } from "../../../../server/src/secret-catalogue.js";
import { acceptsValue } from "../../../../server/src/secret-value.js";

const MARKERS: Record<SecretCatalogueKind, string> = {
  api_key: "[REDACTED_TOKEN]",
  jwt: "[REDACTED_JWT]",
  private_key: "[REDACTED_PRIVATE_KEY]",
  credential: "[REDACTED]",
  connection_string: "[REDACTED]",
};

const COMPILED = SECRET_CATALOGUE.map((rule) => ({ rule, regex: compileRule(rule) }));

/** Masks every rule's matches in order, and returns the text and how many were masked. */
export function maskSecrets(input: string): { text: string; replacements: number } {
  let text = input;
  let replacements = 0;
  for (const { rule, regex } of COMPILED) {
    let output = "";
    let last = 0;
    let found = 0;
    regex.lastIndex = 0;
    for (const match of text.matchAll(regex)) {
      const groups = match.groups ?? {};
      const whole = match[0];
      const secret = groups.secret ?? whole;
      // A type name, a variable or a placeholder where a secret would be.
      if (!acceptsValue(rule.valueCheck, secret, groups.key ?? groups.user, groups.host)) continue;
      const start = match.index;
      const span = match.indices?.groups?.secret ?? [start, start + whole.length];
      output += text.slice(last, span[0]) + MARKERS[rule.kind] + text.slice(span[1], start + whole.length);
      last = start + whole.length;
      found += 1;
    }
    if (found > 0) {
      text = output + text.slice(last);
      replacements += found;
    }
  }
  return { text, replacements };
}
