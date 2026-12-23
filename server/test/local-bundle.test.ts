import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ParserRegistry, type SessionSeed } from "../libs/parsers/src/index.js";
import type { Session } from "../libs/canonical/src/generated.js";
import { FormatDetector } from "../src/ingest/format-detection.js";

const bundle = JSON.parse(readFileSync("../contracts/fixtures/canonical-bundle/v1/session-1/input/bundle.json", "utf8")) as {sessions: Session[]};
const initial = bundle.sessions[0]!;
const seed: SessionSeed = {
  ...initial,
  source: { ...initial.source, machineId: "0191cafe-0000-7000-8000-000000000022" },
  visibility: { scope: "private", ownerId: "0191cafe-0000-7000-8000-000000000033" },
};
function parse(sessions: Session[], context = seed) {
  const raw = Buffer.from(JSON.stringify({ memoarBundle: "0.2.0", localCapture: 1, sessions }));
  const format = new FormatDetector().detect("canonical-bundle", raw);
  return new ParserRegistry().parse({ ...format, raw, seed: context });
}
describe("locally normalized sessions", () => {
  it("binds the transcript to the authenticated owner and preserves IDs across updates", () => {
    const before = parse([initial]);
    const after = parse([{ ...initial, title: "continued" }]);
    if (before.kind !== "parsed" || after.kind !== "parsed") throw new Error("expected local sessions");
    const s = before.sessions[0]!;
    expect(s.source.machineId).toBe(seed.source.machineId);
    expect(s.visibility).toEqual(seed.visibility);
    expect(s.id).not.toBe(initial.id);
    expect(after.sessions[0]!.id).toBe(s.id);
    expect(after.sessions[0]!.turns).toEqual(s.turns);
    for (const t of s.turns) if (t.parentId) expect(s.turns.some((p) => p.id === t.parentId)).toBe(true);
    const other = parse([initial], { ...seed, visibility: { ...seed.visibility, ownerId: "0191cafe-0000-7000-8000-000000000044" } });
    expect(other.kind === "parsed" && other.sessions[0]!.id !== s.id).toBe(true);
  });
  it("distinguishes empty files from invalid snapshots", () => {
    expect(parse([]).kind).toBe("empty");
    expect(parse([initial, initial]).kind).toBe("unknown");
  });
});
