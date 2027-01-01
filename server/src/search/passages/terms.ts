/**
 * How passage text and queries become search terms, the same way for every
 * language.
 *
 * Both sides go through these steps in Node, not in Postgres, so they agree
 * whatever locale the database was created with: a database on the C locale
 * lowercases ASCII only, and English stemming turned every other language
 * into nonsense. The text is normalized (NFKC, lowercase, optional marks
 * removed) and indexed with the language-neutral `simple` configuration.
 *
 * Scripts written without spaces (Chinese, Japanese, Thai and their
 * neighbours) have no words for a tokenizer to find, so each run of them is
 * also indexed as its single characters and character pairs, and a query run
 * asks for all of its pairs. Korean is treated the same, which finds a word
 * inside its particles.
 *
 * Code is half of what an agent session says, so identifiers are expanded:
 * `sessionListStats`, `session_list_stats` and `server/src/search/backends.ts`
 * are each indexed whole, joined into one word, and as their parts.
 */

const WORD = "\\p{L}\\p{N}\\p{M}";
/** A token with possible structure inside it. Marks belong to words: Hindi and Thai vowels are marks. */
const TOKEN = new RegExp(`[\\p{L}\\p{N}][${WORD}_./:#@-]*[${WORD}]|[\\p{L}\\p{N}]`, "gu");
const STRUCTURED = /[_./:#@-]|\p{Ll}\p{Lu}|\p{Lu}\p{Lu}\p{Ll}|\p{L}\p{N}|\p{N}\p{L}/u;
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}\\u30fc\\u3005";
const UNSPACED_RUN = new RegExp(`(?:[${UNSPACED}]\\p{M}*)+`, "gu");
const UNSPACED_ONLY = new RegExp(`^(?:[${UNSPACED}]\\p{M}*)+$`, "u");
/**
 * Marks that only decorate a letter: Latin, Greek and Cyrillic accents, Hebrew
 * points and Arabic short vowels, which writers mostly leave out. Marks that
 * are letters in their own script (Devanagari or Thai vowels) are kept.
 */
const OPTIONAL_MARKS = /[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u064b-\u065f\u0670]/gu;
/** Longer tokens are hashes and encoded data. Their parts are not worth indexing. */
const LONGEST_EXPANDED = 120;

/** NFKC, lowercase, optional marks removed, ß as ss. The same on both sides of a match. */
export function fold(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(OPTIONAL_MARKS, "").normalize("NFKC")
    .replace(/ß/gu, "ss").replace(/ς/gu, "σ").replace(/ı/gu, "i");
}

/** The characters of a run, each with its marks. */
function characters(run: string): string[] {
  return run.match(/\P{M}\p{M}*/gu) ?? [];
}

/** A run of an unspaced script as indexed: whole, then its characters, then its pairs. */
function unspacedForms(run: string): string {
  const units = characters(run);
  if (units.length < 2) return run;
  const pairs = units.slice(1).map((unit, index) => `${units[index]}${unit}`);
  return `${run} ${units.join(" ")} ${pairs.join(" ")}`;
}

/** The parts of an identifier, folded: camelCase, snake_case, kebab-case, paths and dotted names. */
export function identifierParts(token: string): string[] {
  const spaced = token
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, "$1$2 ");
  return fold(spaced).split(new RegExp(`[^${WORD}]+`, "u")).filter((part) => part.length > 0);
}

/** The token followed by its joined form and its parts, when it has any structure. */
function expandToken(token: string): string {
  if (token.length > LONGEST_EXPANDED || !STRUCTURED.test(token)) return token;
  const parts = identifierParts(token);
  if (parts.length < 2) return token;
  return `${token} ${parts.join("")} ${parts.join(" ")}`;
}

/** Unspaced runs stand apart from the Latin or digits written against them. */
function separateUnspaced(text: string): string {
  return text.replace(UNSPACED_RUN, (run) => ` ${run} `);
}

/** The Arabic article written onto a word. Indexed also without it, so either form finds the other. */
const ARABIC_ARTICLE = /(?<![\p{L}\p{M}])ال([\p{L}\p{M}]{2,})/gu;

/** What a passage is indexed as: folded, identifiers expanded, unspaced runs as characters and pairs. */
export function indexText(text: string): string {
  return fold(separateUnspaced(text).replace(TOKEN, expandToken))
    .replace(UNSPACED_RUN, unspacedForms)
    .replace(ARABIC_ARTICLE, "ال$1 $1");
}

/**
 * A long plain word also matches the words that begin with its first three
 * quarters: "Sitzung" finds "Sitzungen", "данных" finds "данные", "deploying"
 * finds "deployed". Inflection without a stemmer for any one language.
 */
const SHORTEST_PREFIXED = 6;

function plainWord(word: string): QueryTerm {
  const units = [...word];
  const article = /^ال[\p{L}\p{M}]{2,}$/u.test(word) ? word.slice(2) : null;
  const alternatives = article ? [word, article] : [word];
  if (units.length < SHORTEST_PREFIXED || /\p{N}/u.test(word)) {
    return { lexemes: alternatives, tsquery: alternatives.length > 1 ? `(${alternatives.join(" | ")})` : word, exact: alternatives };
  }
  const stem = units.slice(0, Math.max(5, Math.ceil(units.length * 0.75))).join("");
  return { lexemes: [...alternatives, stem], tsquery: `(${alternatives.join(" | ")} | ${stem}:*)`, exact: alternatives, prefix: stem };
}

/** One term of a query: its alternatives, any of which may match. */
export interface QueryTerm {
  /** Every lexeme the term stands for, for the excerpt and the rarity count. */
  readonly lexemes: readonly string[];
  /** The tsquery fragment, word characters only. */
  readonly tsquery: string;
  /** Lexemes any one of which matches the term. */
  readonly exact: readonly string[];
  /** Lexemes beginning with this also match it. */
  readonly prefix?: string;
  /** Lexemes that match the term together, all of them in one passage. */
  readonly all?: readonly string[];
}

/**
 * The terms of an unspaced run: each character pair on its own. A question
 * written in Chinese or Japanese is one run, and asking for all of its pairs
 * at once asked for the whole sentence. Pairs are weighted by rarity like
 * words, so the pairs of particles and question words count for little.
 */
function unspacedTerms(folded: string): QueryTerm[] {
  const units = characters(folded);
  if (units.length < 2) return [{ lexemes: [folded], tsquery: folded, exact: [folded] }];
  const pairs = [...new Set(units.slice(1).map((unit, index) => `${units[index]}${unit}`))];
  return pairs.map((pair) => ({ lexemes: [pair], tsquery: pair, exact: [pair] }));
}

function termsOf(token: string): QueryTerm[] {
  const folded = fold(token);
  if (UNSPACED_ONLY.test(folded)) return unspacedTerms(folded);
  const parts = identifierParts(token);
  if (parts.length === 0) return [];
  if (parts.length === 1) return [plainWord(parts[0]!)];
  const joined = parts.join("");
  return [{ lexemes: [joined, ...parts], tsquery: `(${joined} | (${parts.join(" & ")}))`, exact: [joined], all: parts }];
}

export interface ParsedQuery {
  readonly terms: readonly QueryTerm[];
  /** The person wrote OR between terms, so any of them is enough. */
  readonly anyTerm: boolean;
}

/** The most terms a query is searched by. A question of twenty words, or a sentence of character pairs. */
const MOST_TERMS = 24;

/**
 * The terms of a query. No word is dropped as too common: which words are
 * common depends on the language, and the rarity weighting of the any-term
 * search handles them in every language instead.
 *
 * Quotes and minus signs from web search syntax are read as plain words. "OR"
 * between words asks for any of them, as agents are told to try when a search
 * is empty.
 */
export function parseQuery(query: string): ParsedQuery {
  const tokens = separateUnspaced(query).match(TOKEN) ?? [];
  const anyTerm = tokens.some((token) => token === "OR") && tokens.length > 2;
  const seen = new Set<string>();
  const terms: QueryTerm[] = [];
  for (const token of tokens) {
    if (token === "OR") continue;
    for (const term of termsOf(token)) {
      if (seen.has(term.tsquery)) continue;
      seen.add(term.tsquery);
      terms.push(term);
    }
  }
  return { terms: terms.slice(0, MOST_TERMS), anyTerm };
}

/** The longest single words of the query, for the misspelling fallback. */
export function correctableTerms(parsed: ParsedQuery, most = 3): string[] {
  return parsed.terms
    .map((term) => term.lexemes[0]!)
    .filter((lexeme, index) => !parsed.terms[index]!.tsquery.includes("&") && [...lexeme].length >= 4 && !/\p{N}/u.test(lexeme))
    .sort((left, right) => right.length - left.length || left.localeCompare(right))
    .slice(0, most);
}

/** A word as a tsquery operand: word characters only, or null when none are left. */
export function lexemeQuery(word: string): string | null {
  const safe = fold(word).replace(new RegExp(`[^${WORD}]+`, "gu"), "");
  return safe.length > 0 ? safe : null;
}
