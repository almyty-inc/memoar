import { fold } from "./terms.js";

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

/**
 * The part of a passage around the first query term it contains, as plain
 * text. Matching is on folded text, so "Übergabe" in a query finds "übergabe"
 * in the passage. Without a match it is the start of the passage.
 */
export function passageExcerpt(text: string, lexemes: readonly string[], maximum = 280): string {
  const { folded, origins } = foldedWithOrigins(text);
  let first = -1;
  for (const lexeme of lexemes) {
    if (!lexeme) continue;
    const at = folded.indexOf(lexeme);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  const origin = first >= 0 ? origins[first] ?? 0 : 0;
  let start = Math.max(0, origin - Math.floor(maximum / 3));
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < origin) start = space + 1;
  }
  return text.slice(start, start + maximum).replace(/\s+/gu, " ").trim();
}
