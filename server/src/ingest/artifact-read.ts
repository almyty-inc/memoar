import type { ParserRegistry, ParseResult, SessionSeed } from "../../libs/parsers/src/index.js";
import type { RawArtifactRecord } from "../archive-store.js";
import type { SecretPattern } from "../redaction.js";
import type { FormatDetector, SecretFinding, SecretScanner } from "./detection.js";
import { WHOLE_PARSE_BYTES } from "./limits.js";
import { objectChunks, type ObjectStorage } from "./object-storage.js";
import { parseStreamed, parsesStreamed } from "./stream-parse.js";

export interface ArtifactReaders {
  objects: ObjectStorage;
  parsers: ParserRegistry;
  detector: FormatDetector;
  scanner: SecretScanner;
}

/** What an artifact parsed to, and the secrets found in its bytes. */
export interface ArtifactRead {
  result: ParseResult;
  /** Asked only for an artifact that parsed, which is when the findings are saved. */
  findings(): Promise<SecretFinding[]>;
}

type Format = { source: string; version: string };

/**
 * Reads, detects and parses one stored artifact.
 *
 * A large Claude Code or Codex transcript is streamed from storage and parsed
 * and scanned in the same pass (see `parsesStreamed`). Everything else is read
 * whole, detected, parsed, and scanned only once it has parsed.
 */
export async function readArtifact(
  readers: ArtifactReaders,
  artifact: RawArtifactRecord,
  seed: (format: Format) => SessionSeed,
  patterns: () => Promise<readonly SecretPattern[]>,
): Promise<ArtifactRead> {
  if (parsesStreamed(artifact.source, artifact.size)) {
    const streamed = await parseStreamed(await objectChunks(readers.objects, artifact.objectKey), {
      source: artifact.source,
      detector: readers.detector,
      parsers: readers.parsers,
      scanner: readers.scanner,
      patterns: await patterns(),
      seed,
    });
    if (streamed) return { result: streamed.result, findings: () => Promise.resolve(streamed.findings) };
  }
  if (artifact.size > WHOLE_PARSE_BYTES) {
    // Kept, as every artifact is, so a parser that can stream it reads it later.
    const diagnostic = `${artifact.size} bytes is past the ${WHOLE_PARSE_BYTES} bytes this format is parsed whole up to. The bytes are kept.`;
    return { result: { kind: "unknown", diagnostic, raw: new Uint8Array(0) }, findings: () => Promise.resolve([]) };
  }
  const bytes = await readers.objects.get(artifact.objectKey);
  const format = readers.detector.detect(artifact.source, bytes);
  const result = readers.parsers.parse({ source: format.source, version: format.version, raw: bytes, seed: seed(format) });
  return {
    result,
    findings: async () => {
      const chosen = await patterns();
      return format.source === "codex" || format.source === "claude-code"
        ? readers.scanner.scanJsonLines(bytes, chosen)
        : readers.scanner.scan(bytes, chosen);
    },
  };
}
