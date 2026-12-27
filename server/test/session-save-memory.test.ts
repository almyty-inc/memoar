import { describe, expect, it } from "vitest";
import { withoutNulBytes } from "../src/store/nul-bytes.js";
import { batchesOf } from "../src/store/postgres/session-rows.js";

const NUL = String.fromCharCode(0);

describe("cleaning a session of NUL bytes", () => {
  it("hands back the very same objects when there is nothing to clean", () => {
    const session = { title: "clean", turns: [{ blocks: [{ text: "a" }, { data: { nested: ["b"] } }] }] };
    expect(withoutNulBytes(session)).toBe(session);
  });

  it("copies only the path down to a NUL and shares the rest", () => {
    const untouched = { blocks: [{ text: "fine" }] };
    const session = { title: "t", turns: [untouched, { blocks: [{ text: `bad${NUL}byte` }] }] };
    const cleaned = withoutNulBytes(session);
    expect(cleaned).not.toBe(session);
    expect(cleaned.turns[0]).toBe(untouched);
    expect(cleaned.turns[1]!.blocks[0]!.text).toBe("bad\uFFFDbyte");
    expect(session.turns[1]!.blocks[0]!.text).toBe(`bad${NUL}byte`);
  });

  it("cleans keys too", () => {
    expect(withoutNulBytes({ [`k${NUL}`]: 1, other: 2 })).toEqual({ "k\uFFFD": 1, other: 2 });
  });
});

describe("batching rows for insert", () => {
  const row = (text: string) => ({ id: "x", text, data: null });

  it("splits by characters so large blocks never share one statement", () => {
    const rows = [row("a".repeat(600)), row("b".repeat(600)), row("c".repeat(100)), row("d".repeat(100))];
    const sizes = [...batchesOf(rows, 3, 1_000)].map((batch) => batch.length);
    expect(sizes).toEqual([1, 3]);
  });

  it("sends a block larger than the budget alone rather than refusing it", () => {
    const sizes = [...batchesOf([row("z".repeat(5_000)), row("y")], 3, 1_000)].map((batch) => batch.length);
    expect(sizes).toEqual([1, 1]);
  });

  it("still holds a statement under the bind parameter limit", () => {
    const rows = Array.from({ length: 5_000 }, () => row(""));
    const sizes = [...batchesOf(rows, 10)].map((batch) => batch.length);
    expect(sizes).toEqual([2_000, 2_000, 1_000]);
  });
});
