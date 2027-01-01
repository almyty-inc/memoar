import { fold } from "./terms.js";

/** A query lexeme and how much finding it counts: its rarity in the archive. */
export interface WeightedLexeme { lexeme: string; weight: number }

/**
 * A folded copy of the text and, for each folded character, where it came
 * from. Folding can change the length ("ß" becomes "ss"), so a position found
 * in the folded copy has to be mapped back before the original is sliced.
 */
function foldedWithOrigins(text: string): { folded: string; origins: number[] } {
  let folded = "";
  const origins: number[] = [];
  let index = 0;
  for (const character of text) {
    const piece = fold(character);
    folded += piece;
    for (let repeat = 0; repeat < piece.length; repeat += 1) origins.push(index);
    index += character.length;
  }
  return { folded, origins };
}

/** Occurrences of one lexeme counted per passage, so a word repeated in a log cannot fill the list. */
const MOST_OCCURRENCES = 40;
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

interface Hit { at: number; lexeme: string; weight: number }

/** Where the lexemes occur, each at the start of a word (anywhere, in scripts written without spaces). */
function occurrences(folded: string, lexemes: readonly WeightedLexeme[]): Hit[] {
  const best = new Map<number, Hit>();
  for (const { lexeme, weight } of lexemes) {
    if (!lexeme) continue;
    const anywhere = UNSPACED.test(lexeme);
    let from = 0;
    for (let found = 0; found < MOST_OCCURRENCES;) {
      const at = folded.indexOf(lexeme, from);
      if (at < 0) break;
      from = at + 1;
      if (!anywhere && at > 0 && WORD_CHARACTER.test(folded[at - 1]!)) continue;
      found += 1;
      const current = best.get(at);
      if (!current || current.weight < weight) best.set(at, { at, lexeme, weight });
    }
  }
  return [...best.values()].sort((left, right) => left.at - right.at);
}

/**
 * The window of the given width holding the most weight of distinct lexemes:
 * where the rare words of the query stand together, not where the first
 * common one does.
 */
function densestWindow(hits: readonly Hit[], width: number): number {
  let bestAt = hits[0]?.at ?? 0;
  let bestWeight = -1;
  const counts = new Map<string, number>();
  let weight = 0;
  let left = 0;
  for (const hit of hits) {
    counts.set(hit.lexeme, (counts.get(hit.lexeme) ?? 0) + 1);
    if (counts.get(hit.lexeme) === 1) weight += hit.weight;
    while (hit.at - hits[left]!.at > width) {
      const gone = hits[left]!;
      const remaining = counts.get(gone.lexeme)! - 1;
      counts.set(gone.lexeme, remaining);
      if (remaining === 0) weight -= gone.weight;
      left += 1;
    }
    if (weight > bestWeight) {
      bestWeight = weight;
      bestAt = hits[left]!.at;
    }
  }
  return bestAt;
}

/**
 * The part of a passage where the query's rarest terms stand closest
 * together, as plain text. Matching is on folded text, so "Übergabe" in a
 * query finds "übergabe" in the passage. Without a match it is the start of
 * the passage.
 */
export function passageExcerpt(text: string, lexemes: readonly WeightedLexeme[], maximum = 280): string {
  const { folded, origins } = foldedWithOrigins(text);
  const hits = occurrences(folded, lexemes);
  const origin = hits.length > 0 ? origins[densestWindow(hits, Math.floor(maximum * 0.7))] ?? 0 : 0;
  let start = Math.max(0, origin - Math.floor(maximum / 6));
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < origin) start = space + 1;
  }
  return text.slice(start, start + maximum).replace(/\s+/gu, " ").trim();
}
