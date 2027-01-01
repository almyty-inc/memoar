import type { ParsedQuery, QueryTerm } from "./terms.js";

/**
 * Term weights for BM25 (Robertson and Zaragoza, "The Probabilistic Relevance
 * Framework: BM25 and Beyond", 2009), in every language alike.
 *
 * A word's weight is its rarity in the archive's passages, its inverse
 * document frequency. "the", "der", "и", "的" and "wie haben wir" are in most
 * passages of an archive written in those languages and weigh almost nothing,
 * so a question phrased in full sentences is searched by its rare words,
 * without a list of common words for each language.
 */
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;

/** The most terms the candidate search is built from. The rest still count towards the score. */
const MOST_RETRIEVAL_TERMS = 6;
/**
 * A term whose weight is below this share of the rarest term's is too common
 * to find passages by. It is not dropped: it still adds its small weight to
 * the passages the rarer terms found.
 */
const RETRIEVAL_SHARE = 0.35;

export interface WeightedTerm {
  readonly term: QueryTerm;
  /** Passages holding the term, estimated from its lexemes. */
  readonly df: number;
  readonly idf: number;
}

export interface CorpusTerms {
  /** Passages in the archive. */
  readonly passages: number;
  /** Average distinct lexemes per passage, for length normalization. */
  readonly averageLength: number;
  readonly terms: readonly WeightedTerm[];
}

/** The BM25 inverse document frequency, never negative. */
export function bm25Idf(df: number, passages: number): number {
  return Math.log(1 + (passages - df + 0.5) / (df + 0.5));
}

/** Lexeme counts as read from the archive's term statistics. */
export interface LexemeCounts {
  readonly exact: ReadonlyMap<string, number>;
  readonly prefixes: ReadonlyMap<string, number>;
}

/**
 * How many passages hold a term, estimated from its lexemes' counts.
 *
 * Any of its exact forms, or a word beginning with its stem, counts once per
 * passage at most, so the larger of the two sums is taken. A term whose parts
 * must all match is no more common than its rarest part. A term the
 * statistics have never seen is new or rare, and counts as one passage.
 */
export function termDocumentFrequency(term: QueryTerm, counts: LexemeCounts, passages: number): number {
  const exact = term.exact.reduce((sum, lexeme) => sum + (counts.exact.get(lexeme) ?? 0), 0);
  const prefix = term.prefix ? counts.prefixes.get(term.prefix) ?? 0 : 0;
  const parts = term.all?.length ? Math.min(...term.all.map((lexeme) => counts.exact.get(lexeme) ?? 0)) : 0;
  return Math.max(1, Math.min(passages, Math.max(exact, prefix) + parts));
}

/** Weights for every term of a query, given the lexeme counts of the archive. */
export function weighTerms(parsed: ParsedQuery, counts: LexemeCounts, passages: number): WeightedTerm[] {
  return parsed.terms.map((term) => {
    const df = termDocumentFrequency(term, counts, passages);
    return { term, df, idf: bm25Idf(df, passages) };
  });
}

/** Every exact lexeme and stem the statistics need to be asked about. */
export function lexemesToCount(parsed: ParsedQuery): { exact: string[]; prefixes: string[] } {
  const exact = new Set<string>();
  const prefixes = new Set<string>();
  for (const term of parsed.terms) {
    for (const lexeme of [...term.exact, ...(term.all ?? [])]) exact.add(lexeme);
    if (term.prefix) prefixes.add(term.prefix);
  }
  return { exact: [...exact].sort(), prefixes: [...prefixes].sort() };
}

/**
 * The terms passages are found by: the rarest few, and none far more common
 * than the rarest. The order is rarest first.
 */
export function retrievalTerms(terms: readonly WeightedTerm[]): WeightedTerm[] {
  const sorted = [...terms].sort((left, right) => right.idf - left.idf || left.term.tsquery.localeCompare(right.term.tsquery));
  const top = sorted[0]?.idf ?? 0;
  const informative = sorted.filter((term) => term.idf >= top * RETRIEVAL_SHARE);
  return informative.slice(0, MOST_RETRIEVAL_TERMS);
}

/**
 * How many of the retrieval terms a passage must hold in the first, most
 * precise round. One or two terms must all match. Of more, most must, so a
 * question that names six things finds the passage that has four of them
 * before the passages that have one.
 */
export function firstMinimumMatch(count: number): number {
  return count <= 2 ? count : Math.max(2, Math.ceil(count * 0.6));
}

function combinations<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) return [[]];
  if (items.length < size) return [];
  const [first, ...rest] = items;
  return [...combinations(rest, size - 1).map((tail) => [first!, ...tail]), ...combinations(rest, size)];
}

/** A tsquery matching the passages that hold at least `minimum` of the terms. */
export function atLeastQuery(terms: readonly WeightedTerm[], minimum: number): string {
  const size = Math.max(1, Math.min(minimum, terms.length));
  const groups = combinations(terms.map((term) => term.term.tsquery), size);
  return groups.map((group) => (group.length === 1 ? group[0]! : `(${group.join(" & ")})`)).join(" | ");
}

/**
 * The best score a passage of average length could reach, the sum of every
 * term's saturated weight, so that scores read as a share of it and stay
 * comparable across queries of different lengths.
 */
export function maximumScore(terms: readonly WeightedTerm[]): number {
  return Math.max(Number.EPSILON, terms.reduce((sum, term) => sum + term.idf, 0));
}
