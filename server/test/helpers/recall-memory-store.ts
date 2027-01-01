import type { PassageSpan } from "../../src/recall/store.js";

export { MemoryRecallStore } from "../../src/store/memory/recall-candidates.js";

/** A span with a hash derived from its text. */
export function span(ordinal: number, text: string, writtenAt: string): PassageSpan {
  return { ordinal, turnStart: ordinal, turnEnd: ordinal, text, hash: `h:${text}`, writtenAt };
}
