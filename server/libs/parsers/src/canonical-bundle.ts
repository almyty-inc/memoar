import type { Session } from "../../canonical/src/generated.js";
import { derivedUuid, isRecord, isUuid } from "./common.js";
import type { ParseRequest, ParseResult, VersionedParser } from "./types.js";

/**
 * The first id in a bundle that a uuid column would refuse, if there is one.
 *
 * Checked here rather than left to the database, which reports one id at a time
 * from inside a failed transaction and says nothing about which session it
 * belonged to.
 */
function firstUnstorableId(sessions: readonly Session[]): string | null {
  for (const session of sessions) {
    if (!isUuid(session.id)) return `session ${session.id}`;
    for (const turn of session.turns ?? []) {
      if (!isUuid(turn.id)) return `turn ${turn.id}`;
      if (turn.parentId && !isUuid(turn.parentId)) return `turn parent ${turn.parentId}`;
      for (const block of turn.blocks ?? []) {
        if (!isUuid(block.id)) return `block ${block.id}`;
      }
    }
  }
  return null;
}

/** Memoar's own export format: canonical sessions round-trip byte-exact. */
export class CanonicalBundleParser implements VersionedParser {
  readonly source = "canonical-bundle";
  readonly versions = ["v1"] as const;

  parse(request: ParseRequest): ParseResult {
    try {
      const input = JSON.parse(Buffer.from(request.raw).toString("utf8")) as unknown;
      if (!isRecord(input) || typeof input.memoarBundle !== "string" || !Array.isArray(input.sessions)) {
        return { kind: "unknown", diagnostic: "canonical-bundle requires memoarBundle version and a sessions array", raw: request.raw };
      }
      const sessions = structuredClone(input.sessions) as Session[];
      // Every other parser derives a storable id when its source does not use
      // uuids. This one must not: a bundle is memoar's own export, and the
      // point of re-importing one is that a session keeps the identity it had.
      // Deriving new ids here would silently renumber an archive being moved
      // between deployments, so an id that cannot be stored is a bad bundle and
      // is refused while the raw bytes are still kept.
      const offending = firstUnstorableId(sessions);
      if (offending) {
        return { kind: "unknown", diagnostic: `canonical-bundle contains an id that is not a uuid: ${offending}`, raw: request.raw };
      }
      // Local readers cannot know the account owner. Bind the imported
      // conversation to the authenticated seed, including on reprocessing.
      // An exported bundle without the transport marker round-trips unchanged.
      if (input.localCapture === 1) {
        if (sessions.length === 0) return { kind: "empty", parser: "canonical-bundle:v1:0.2.0", diagnostic: "Empty local session" };
        const identities = new Set<string>();
        for (const session of sessions) {
          const native = session.source.nativeSessionId;
          if (!native || identities.has(native)) throw new Error("Missing or repeated local identity");
          identities.add(native);
          session.source.machineId = request.seed.source.machineId;
          session.visibility = request.seed.visibility;
          session.provenance = request.seed.provenance;
          session.id = derivedUuid(JSON.stringify([session.visibility.ownerId, session.source.tool, native]));
          const ids = new Map(session.turns.map((t) => [t.id, derivedUuid(session.id + t.id)]));
          for (const turn of session.turns) {
            turn.id = ids.get(turn.id)!;
            turn.parentId = turn.parentId ? ids.get(turn.parentId) ?? null : null;
            for (const block of turn.blocks) block.id = derivedUuid(session.id + block.id);
          }
        }
      }
      return {
        kind: "parsed",
        parser: `canonical-bundle:v1:${input.memoarBundle}`,
        sessions,
      };
    } catch {
      return { kind: "unknown", diagnostic: "canonical-bundle payload is not valid JSON", raw: request.raw };
    }
  }
}
