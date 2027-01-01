import { describe, expect, it } from "vitest";
import {
  atLeastQuery, bm25Idf, firstMinimumMatch, maximumScore, retrievalTerms, termDocumentFrequency, weighTerms, type LexemeCounts,
} from "../src/search/passages/term-weights.js";
import { fold, parseQuery } from "../src/search/passages/terms.js";

const PASSAGES = 200_000;

/** Counts as an archive would have them: function words in most passages, names and identifiers in a few. */
function counts(exact: Record<string, number>, prefixes: Record<string, number> = {}): LexemeCounts {
  return { exact: new Map(Object.entries(exact)), prefixes: new Map(Object.entries(prefixes)) };
}

const picked = (query: string, lexemes: LexemeCounts): string[] =>
  retrievalTerms(weighTerms(parseQuery(query), lexemes, PASSAGES)).map((term) => term.term.exact[0]!);

describe("BM25 term weights", () => {
  it("weighs a word by its rarity and never below zero", () => {
    expect(bm25Idf(1, PASSAGES)).toBeGreaterThan(bm25Idf(1_000, PASSAGES));
    expect(bm25Idf(PASSAGES, PASSAGES)).toBeGreaterThanOrEqual(0);
  });

  it("estimates a term from its forms, its stem and its parts, and treats an unseen word as rare", () => {
    const [word] = parseQuery("Sitzungen").terms;
    expect(termDocumentFrequency(word!, counts({ sitzungen: 40 }, { sitzung: 90 }), PASSAGES)).toBe(90);
    const [identifier] = parseQuery("sessionListStats").terms;
    expect(termDocumentFrequency(identifier!, counts({ sessionliststats: 3, session: 9_000, list: 7_000, stats: 800 }), PASSAGES)).toBe(803);
    expect(termDocumentFrequency(word!, counts({}), PASSAGES)).toBe(1);
  });
});

describe("retrieval terms for questions in any language", () => {
  it("finds a German question by its rare words, not by its question words", () => {
    const lexemes = counts(
      { wie: 90_000, haben: 80_000, wir: 85_000, das: 120_000, problem: 9_000, gelost: 700, dass: 70_000, die: 150_000, claudeanmeldung: 0, claude: 30_000, anmeldung: 60, in: 140_000, der: 130_000, desktopapp: 20, desktop: 4_000, app: 25_000, bei: 60_000, checking: 300, your: 20_000, session: 40_000, hangt: 40 },
      { problem: 9_500, anmeldun: 60, desktopa: 20, checkin: 310, session: 41_000 },
    );
    const terms = picked("Wie haben wir das Problem gelöst, dass die Claude-Anmeldung in der Desktop-App bei \"Checking your Claude session\" hängt?", lexemes);
    expect(terms).toEqual(expect.arrayContaining(["claudeanmeldung", "hangt", "desktopapp", "checking"]));
    for (const common of ["wie", "haben", "wir", "das", "dass", "die", "der", "bei", "in"]) expect(terms).not.toContain(common);
  });

  it("does the same for English, Russian, Japanese and Arabic, with no list of common words", () => {
    expect(picked("why did the grok runs fail with payment required", counts({ why: 30_000, did: 40_000, the: 190_000, grok: 90, runs: 5_000, fail: 8_000, with: 100_000, payment: 300, required: 12_000 })))
      .toEqual(expect.arrayContaining(["grok", "payment"]));
    const russian = picked("Почему не работает импорт счетов в бухгалтерии", counts({ почему: 8_000, не: 90_000, работает: 9_000, импорт: 120, счетов: 200, в: 150_000, бухгалтерии: 60 }, { работае: 9_100, бухгалт: 80 }));
    expect(russian).toEqual(expect.arrayContaining(["импорт", "счетов", "бухгалтерии"]));
    expect(russian).not.toContain("не");
    const japanese = picked("データベースの移行はなぜ失敗しましたか", counts({
      "デー": 50, "ータ": 60, "タベ": 400, "ベー": 700, "ース": 900, "スの": 800, "の移": 400, "移行": 30, "行は": 500, "はな": 20_000,
      "なぜ": 9_000, "ぜ失": 3, "失敗": 80, "敗し": 100, "しま": 50_000, "まし": 60_000, "した": 70_000, "たか": 30_000,
    }));
    expect(japanese).toEqual(expect.arrayContaining(["移行", "失敗"]));
    expect(japanese).not.toContain("まし");
    // Folding drops the hamza, as on the indexed side.
    const ibuprofen = fold("الإيبوبروفين");
    expect(picked("ما الفرق بين الإيبوبروفين والباراسيتامول", counts({ ما: 60_000, الفرق: 900, بين: 50_000, [ibuprofen]: 3, والباراسيتامول: 2 })))
      .toEqual(expect.arrayContaining([ibuprofen, "والباراسيتامول"]));
  });

  it("keeps every word of a short keyword query", () => {
    expect(picked("grpvn bug", counts({ grpvn: 400, bug: 3_000 }))).toEqual(["grpvn", "bug"]);
  });

  it("asks for most rare terms together first, then fewer", () => {
    expect(firstMinimumMatch(1)).toBe(1);
    expect(firstMinimumMatch(2)).toBe(2);
    expect(firstMinimumMatch(5)).toBe(3);
    expect(firstMinimumMatch(6)).toBe(4);
    const terms = weighTerms(parseQuery("alpha beta gamma"), counts({ alpha: 1, beta: 2, gamma: 3 }), PASSAGES);
    expect(atLeastQuery(terms, 2)).toBe("(alpha & beta) | (alpha & gamma) | (beta & gamma)");
    expect(atLeastQuery(terms, 1)).toBe("alpha | beta | gamma");
    expect(maximumScore(terms)).toBeCloseTo(terms.reduce((sum, term) => sum + term.idf, 0));
  });
});
