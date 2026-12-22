import type { ArchivedSession } from "../archive-store.js";
import { words } from "./backends.js";

export interface Passage { ordinal: number; text: string }

const setup = /^\s*(?:<environment_context>|<permissions instructions>|# AGENTS\.md instructions)/iu;

export function embeddingInput(session: Pick<ArchivedSession, "title" | "summary" | "turns">): string {
  let text = session.title.slice(0, 800) + "\n" + (session.summary ?? "").slice(0, 1200);
  for (const turn of session.turns) {
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    for (const block of turn.blocks) {
      if (block.kind !== "text" || !block.text || setup.test(block.text)) continue;
      text += "\n" + block.text.slice(0, turn.role === "user" ? 800 : 1200);
      if (text.length >= 8000) return text.slice(0, 8000);
    }
  }
  return text;
}

export function evidenceTerms(query: string): string[] {
  const tokens = [...new Set(words(query))];
  const specific = tokens.filter((term) => term.length >= 3 && !/^(?:the|for|and|from|what|was|how|that|with|this|are|did)$/u.test(term));
  return (specific.length ? specific : tokens).slice(0, 8);
}

export function passages(session: ArchivedSession, query: string, maximum: number): Passage[] {
  const terms = evidenceTerms(query);
  const blocks: Passage[] = [];
  let best = -1;
  let start = 0;
  let offset = 0;
  for (const turn of session.turns) {
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    for (const block of turn.blocks) {
      if (block.kind !== "text" || !block.text || setup.test(block.text)) continue;
      const lower = block.text.toLowerCase();
      const hits = terms.map((term) => lower.indexOf(term)).filter((pos) => pos >= 0);
      if (hits.length > best) {
        best = hits.length;
        start = blocks.length;
        offset = hits.length ? Math.max(0, Math.min(...hits) - Math.floor(maximum / 4)) : 0;
      }
      blocks.push({ ordinal: turn.ordinal, text: block.text });
    }
  }
  return blocks.slice(start, start + 8).map(({ ordinal, text }, i) => ({
    ordinal, text: text.slice(i === 0 ? offset : 0).slice(0, maximum),
  }));
}
