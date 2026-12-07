import { SecretScanner } from "../../src/ingest/detection.js";
import { BAIT_DOCS } from "./bait.js";
import { SECRET_DOCS, type Doc } from "./secrets.js";

export interface Measurement {
  planted: number;
  found: number;
  findings: number;
  truePositives: number;
  falsePositives: string[];
  missed: string[];
  precision: number;
  recall: number;
}

function layout(doc: Doc): { text: string; spans: [number, number][] } {
  let text = "";
  const spans: [number, number][] = [];
  for (const piece of doc.pieces) {
    if (typeof piece === "string") text += piece;
    else {
      spans.push([text.length, text.length + piece.secret.length]);
      text += piece.secret;
    }
  }
  return { text, spans };
}

/**
 * Scans the benchmark corpus and scores the findings.
 *
 * A finding is a true positive when it overlaps a planted secret. A planted
 * secret is found when any finding overlaps it. Offsets are byte offsets, and
 * the corpus is ASCII apart from one check mark, so each document is scanned
 * as Latin-1-safe text and compared in characters.
 */
export function measure(
  secretDocs: readonly Doc[] = SECRET_DOCS,
  baitDocs: readonly { text: string }[] = BAIT_DOCS,
  scanner = new SecretScanner(),
): Measurement {
  const docs = [...secretDocs.map(layout), ...baitDocs.map((doc) => ({ text: doc.text, spans: [] as [number, number][] }))];
  let planted = 0;
  let found = 0;
  let findings = 0;
  let truePositives = 0;
  const falsePositives: string[] = [];
  const missed: string[] = [];
  for (const { text, spans } of docs) {
    const ascii = text.replaceAll("✓", "+");
    const hits = scanner.scan(Buffer.from(ascii, "utf8"));
    findings += hits.length;
    planted += spans.length;
    const overlaps = (hit: { start: number; end: number }, [start, end]: [number, number]) => hit.start < end && start < hit.end;
    for (const hit of hits) {
      if (spans.some((span) => overlaps(hit, span))) truePositives += 1;
      else falsePositives.push(`${hit.kind}: ${ascii.slice(Math.max(0, hit.start - 24), hit.end + 4).replaceAll("\n", "⏎")}`);
    }
    for (const span of spans) {
      if (hits.some((hit) => overlaps(hit, span))) found += 1;
      else missed.push(ascii.slice(span[0], span[1]));
    }
  }
  return {
    planted, found, findings, truePositives, falsePositives, missed,
    precision: findings === 0 ? 1 : truePositives / findings,
    recall: planted === 0 ? 1 : found / planted,
  };
}
