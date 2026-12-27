import { describe, expect, it } from "vitest";
import { JsonLinesTally, readJsonLines } from "../libs/parsers/src/json-lines.js";
import { eachLine, LineSplitter } from "../libs/parsers/src/line-splitter.js";

type Seen = { lines: [string, number, number][]; overlong: [number, number][] };

/** Splits `text` fed in chunks of `size` bytes and records what came out. */
function split(input: string | Buffer, size: number, cap = Number.POSITIVE_INFINITY): Seen & { binary: boolean } {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const seen: Seen = { lines: [], overlong: [] };
  const splitter = new LineSplitter({
    line: (text, index, terminator) => seen.lines.push([text, index, terminator]),
    overlong: (index, length) => seen.overlong.push([index, length]),
  }, cap);
  for (let start = 0; start < bytes.length; start += size) splitter.push(bytes.subarray(start, start + size));
  splitter.end();
  return { ...seen, binary: splitter.binary };
}

describe("LineSplitter", () => {
  it.each([1, 2, 3, 5, 64])("gives the same lines whatever the chunk size (%i bytes)", (size) => {
    const text = '{"a":1}\n{"b":"two"}\n\n{"c":[3]}\n';
    expect(split(text, size).lines).toEqual([['{"a":1}', 1, 1], ['{"b":"two"}', 2, 1], ["", 3, 1], ['{"c":[3]}', 4, 1]]);
  });

  it("strips CR before LF, also when the CR ends one chunk and the LF starts the next", () => {
    const text = "first\r\nsecond\r\nthird\n";
    for (const size of [1, 6, 7, 100]) {
      expect(split(text, size).lines, `chunk ${size}`).toEqual([["first", 1, 2], ["second", 2, 2], ["third", 3, 1]]);
    }
  });

  it("keeps a CR that no LF follows", () => {
    expect(split("one\rtwo\n", 3).lines).toEqual([["one\rtwo", 1, 1]]);
  });

  it("reads a last line that has no newline after it", () => {
    expect(split("one\ntwo", 2).lines).toEqual([["one", 1, 1], ["two", 2, 0]]);
    expect(split("one\n", 2).lines).toEqual([["one", 1, 1]]);
    expect(split("", 2).lines).toEqual([]);
  });

  it("decodes a multi-byte character split across chunks", () => {
    const text = "📂 snapshot ✓\nnext\n";
    for (const size of [1, 2, 3]) expect(split(text, size).lines.map(([line]) => line)).toEqual(["📂 snapshot ✓", "next"]);
  });

  it("drops a line over the cap without holding it and reads on", () => {
    const long = "x".repeat(50);
    const seen = split(`short\n${long}\nafter\n${long}`, 7, 20);
    expect(seen.lines).toEqual([["short", 1, 1], ["after", 3, 1]]);
    expect(seen.overlong).toEqual([[2, 50], [4, 50]]);
  });

  it("drops a line over the cap that arrives inside one chunk", () => {
    const seen = split(`${"y".repeat(30)}\nok\n`, 1000, 20);
    expect(seen.overlong).toEqual([[1, 30]]);
    expect(seen.lines).toEqual([["ok", 2, 1]]);
  });

  it("takes a line exactly at the cap", () => {
    expect(split(`${"z".repeat(20)}\n`, 3, 20).lines).toEqual([["z".repeat(20), 1, 1]]);
  });

  it("notices a NUL byte anywhere", () => {
    expect(split(Buffer.from([0x7b, 0x7d, 0x0a, 0x00, 0x0a]), 2).binary).toBe(true);
    expect(split("{}\n", 1).binary).toBe(false);
  });

  it("does not see a chunk change after it was pushed", () => {
    const lines: string[] = [];
    const splitter = new LineSplitter({ line: (text) => lines.push(text) });
    const reused = Buffer.from("abc");
    splitter.push(reused);
    reused.write("XYZ");
    splitter.push(Buffer.from("\n"));
    expect(lines).toEqual(["abc"]);
  });

  it("reads bytes in memory in one pass", () => {
    const lines: string[] = [];
    eachLine(Buffer.from("a\r\nb"), { line: (text) => lines.push(text) });
    expect(lines).toEqual(["a", "b"]);
  });
});

describe("JSON lines counting", () => {
  it("counts what it could not read and keeps the first failure", () => {
    const report = readJsonLines(Buffer.from('{"a":1}\nnot json\n[1]\n\n{"b":2}\n'));
    expect(report.records).toEqual([{ a: 1 }, { b: 2 }]);
    expect(report).toMatchObject({ total: 4, invalid: 2, binary: false, firstInvalid: { line: 2, sample: "not json" } });
  });

  it("counts an overlong line as unreadable", () => {
    const tally = new JsonLinesTally();
    tally.read('{"a":1}', 1);
    tally.overlong(2, 99);
    expect(tally).toMatchObject({ total: 2, invalid: 1, records: 1, firstInvalid: { line: 2, reason: "line is 99 bytes, over the per-line limit" } });
    expect(tally.mostlyJson()).toBe(true);
    tally.overlong(3, 99);
    expect(tally.mostlyJson()).toBe(false);
  });
});
