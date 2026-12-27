const MIB = 1024 * 1024;

/**
 * The largest artifact the archive accepts, in bytes: 1 GiB.
 *
 * The capture agent holds every source to its own MAX_ARTIFACT_BYTES and lets
 * Claude Code and Codex transcripts go up to the number `GET /capabilities`
 * reports, so this is what decides how large a transcript can be archived.
 *
 * Why 1 GiB is safe. An upload streams into storage in 8 MiB parts and is
 * hashed as it goes, so the API holds a part, not the file. The worker streams
 * a large transcript the same way and holds the session it makes, not the
 * bytes. Measured on real transcripts, that session is under half the file: a
 * 548 MB Codex rollout peaked at 656 MiB RSS and 318 MiB of heap, and the same
 * rollout twice over, 1.1 GB, at 960 MiB RSS and 540 MiB of heap. The
 * production worker has 2 GiB and a 1120 MiB heap. A synthetic transcript
 * whose every byte is kept as turn text makes a session as large as the file,
 * and past about 700 MB that no longer fits that heap. The parse then stops
 * with `session_too_large` (see stream-parse.ts) instead of taking the worker
 * down, and a larger heap lets it through.
 *
 * Other formats are parsed whole and are still parsed only up to
 * `WHOLE_PARSE_BYTES`. A larger one is stored and kept for a later parser.
 */
export const MAX_ARTIFACT_BYTES = 1024 * MIB;

/**
 * The largest artifact the worker reads whole to parse. This was the archive's
 * limit before transcripts were streamed, and reading whole costs about three
 * times the file at its peak.
 */
export const WHOLE_PARSE_BYTES = 256 * MIB;

/**
 * The limit this deployment enforces, decompressed.
 *
 * `MEMOAR_MAX_ARTIFACT_BYTES` overrides the default. It caps the upload body,
 * a zstd body after decompression, and an append upload's base plus body, and
 * `GET /capabilities` reports it as `ingest.maxArtifactBytes`.
 */
export function maxArtifactBytes(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.MEMOAR_MAX_ARTIFACT_BYTES ?? MAX_ARTIFACT_BYTES);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : MAX_ARTIFACT_BYTES;
}

/**
 * The limit for one upload of this source.
 *
 * `MEMOAR_MAX_JSONL_BYTES` is the older opt-in window that let Claude Code and
 * Codex transcripts past a lower `MEMOAR_MAX_ARTIFACT_BYTES`. It is still
 * honoured, up to the default, so a deployment that set both keeps taking what
 * it took before.
 */
export function ingestLimit(source: string, env: NodeJS.ProcessEnv = process.env): number {
  const limit = maxArtifactBytes(env);
  const tool = source.split("@", 1)[0];
  if (tool !== "claude-code" && tool !== "codex") return limit;
  const window = Number(env.MEMOAR_MAX_JSONL_BYTES ?? 0);
  return Number.isSafeInteger(window) && window > limit ? Math.min(window, MAX_ARTIFACT_BYTES) : limit;
}