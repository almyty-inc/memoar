/**
 * Masking one artifact before upload, the capture agent's `redact_artifact`
 * and `is_text_media`: text is masked, bytes that are not UTF-8 are refused
 * when a lossy reading shows something a mask would remove, and attachment
 * files are masked only when their media type is text.
 */
import { masksEnabled, redactText, type RedactionConfig } from "./redact.js";

/** Bytes that could not be scanned and appear to hold what a mask removes. */
export class UnscannableSecret extends Error {
  constructor() {
    super("the bytes are not text memoar can mask, and they appear to hold a secret");
    this.name = "UnscannableSecret";
  }
}

export interface Masked {
  bytes: Uint8Array;
  replacements: number;
}

const STRICT = new TextDecoder("utf-8", { fatal: true });
const LOSSY = new TextDecoder("utf-8");
const ENCODER = new TextEncoder();

function hits(text: string, config: RedactionConfig): boolean {
  return redactText(text, config).replacements > 0;
}

/** Text stored two bytes to the character: a byte-order mark, or a quarter NULs. */
export function looksLikeUtf16(bytes: Uint8Array): boolean {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return true;
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  if (sample.length < 4) return false;
  let nuls = 0;
  for (const byte of sample) if (byte === 0) nuls += 1;
  return nuls * 4 >= sample.length;
}

/** Whether the ASCII range of a UTF-16 reading, either byte order, trips a mask. */
export function containsSecretUtf16(bytes: Uint8Array, config: RedactionConfig): boolean {
  return [true, false].some((little) => {
    let decoded = "";
    for (let at = 0; at + 1 < bytes.length; at += 2) {
      const unit = little ? (bytes[at]! | (bytes[at + 1]! << 8)) : ((bytes[at]! << 8) | bytes[at + 1]!);
      decoded += unit < 128 ? String.fromCharCode(unit) : " ";
    }
    return hits(decoded, config);
  });
}

/** Masks a text artifact, or refuses one that cannot be masked safely. */
export function maskArtifact(bytes: Uint8Array, config: RedactionConfig): Masked {
  if (!masksEnabled(config)) return { bytes, replacements: 0 };
  let text: string;
  try {
    text = STRICT.decode(bytes);
  } catch {
    if (hits(LOSSY.decode(bytes), config)) throw new UnscannableSecret();
    return { bytes, replacements: 0 };
  }
  const masked = redactText(text, config);
  if (masked.replacements === 0 && looksLikeUtf16(bytes) && containsSecretUtf16(bytes, config)) throw new UnscannableSecret();
  return { bytes: masked.replacements === 0 ? bytes : ENCODER.encode(masked.text), replacements: masked.replacements };
}

const TEXT_TYPES = new Set([
  "application/json", "application/x-ndjson", "application/xml", "application/javascript",
  "application/x-yaml", "application/yaml", "application/x-sh", "application/sql",
]);

/** Whether a file's media type is text the masks apply to. */
export function isTextMedia(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const essence = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return essence.startsWith("text/") || essence.endsWith("+json") || essence.endsWith("+xml") || TEXT_TYPES.has(essence);
}
