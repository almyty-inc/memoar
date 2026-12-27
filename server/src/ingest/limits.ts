const MIB = 1024 * 1024;

/**
 * The largest artifact the archive accepts, in bytes.
 *
 * Mirrors MAX_ARTIFACT_BYTES in the capture agent (agent/crates/memoar-daemon).
 * The two must agree: whichever is smaller is the real limit, and the client
 * cannot tell "too big for this archive" from "we broke" unless the number it
 * checked against is the number the server enforces.
 */
export const MAX_ARTIFACT_BYTES = 256 * MIB;

/**
 * The limit this deployment enforces, decompressed.
 *
 * `MEMOAR_MAX_ARTIFACT_BYTES` overrides the default. It caps the upload body,
 * a zstd body after decompression, and an append upload's base plus body, and
 * `GET /capabilities` reports it as `ingest.maxArtifactBytes`.
 *
 * The opt-in `MEMOAR_MAX_JSONL_BYTES` window for uncompressed Claude Code and
 * Codex uploads is left out on purpose. Detection still refuses some JSONL
 * past 256 MiB (`large_jsonl_*` in detection.ts), so a larger number here
 * would promise more than every upload gets.
 */
export function maxArtifactBytes(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.MEMOAR_MAX_ARTIFACT_BYTES ?? MAX_ARTIFACT_BYTES);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : MAX_ARTIFACT_BYTES;
}
