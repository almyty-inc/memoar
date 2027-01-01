import { promptHash } from "../questions.js";
import type { CandidateRole, Decider, Outcome, Span, SpanJudgment, SpanPair } from "../types.js";

/**
 * A rules-only decider for tests and sandboxes: keyword cues in a few
 * languages, no model. It is deterministic so a test can say exactly which
 * span becomes a candidate. It is not meant to judge a real archive.
 */
/** Any of the phrases as whole words, in any script: `\b` only knows ASCII. */
function cue(phrases: readonly string[]): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${phrases.join("|")})(?![\\p{L}\\p{N}_])`, "iu");
}

const ROLE_CUES: readonly [CandidateRole, RegExp][] = [
  ["constraint", cue(["never", "always", "must(?: not)?", "do not", "don't", "niemals", "immer", "darf nicht", "nie", "jamais", "toujours", "nunca", "siempre"])],
  ["decision", cue(["we decided", "decided", "decision", "we chose", "we will use", "going with", "entschieden", "wir nehmen", "entscheidung", "décidé", "decidimos"])],
  ["preference", cue(["i prefer", "i want", "i like", "please use", "ich will", "ich möchte", "bitte immer", "je préfère", "prefiero"])],
  ["fact", cue(["lives in", "is located", "runs on", "is stored", "the reason is", "liegt in", "läuft auf", "se trouve", "está en"])],
];
const OUTCOME_CUES: readonly [Outcome, RegExp][] = [
  ["failed", cue(["failed", "fails", "error", "crash(?:ed)?", "broke", "deadlock(?:ed)?", "fehlgeschlagen", "fehler", "kaputt", "échoué", "falló"])],
  ["abandoned", cue(["reverted", "abandoned", "dropped", "gave up", "instead", "verworfen", "stattdessen", "abandonné"])],
  ["worked", cue(["works", "worked", "fixed", "passes", "passed", "merged", "funktioniert", "behoben", "fonctionne", "funciona"])],
];
const CHANGING = cue(["version", "v\\d+\\.\\d+", "currently", "right now", "deployed", "today", "aktuell", "derzeit", "heute", "actuellement"]);
const CHANGE_MARKERS = cue(["instead", "no longer", "now use", "replaced", "reverted", "stattdessen", "nicht mehr", "ersetzt", "plus maintenant", "en lugar"]);
const WIDE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Words in every script. Scripts written without spaces become character pairs. */
export function tokens(text: string): Set<string> {
  const found = new Set<string>();
  for (const word of text.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (!WIDE_SCRIPT.test(word)) {
      if (word.length > 2) found.add(word);
      continue;
    }
    const characters = [...word];
    if (characters.length === 1) found.add(word);
    for (let index = 0; index + 1 < characters.length; index += 1) found.add(characters[index]! + characters[index + 1]!);
  }
  return found;
}

/** Share of the smaller token set found in the other, in [0, 1]. */
export function overlap(left: string, right: string): number {
  return overlapOf(tokens(left), tokens(right));
}

/** `overlap` over token sets already built, for callers comparing one text with many. */
export function overlapOf(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

export class RulesDecider implements Decider {
  readonly mechanism = "rules";
  readonly promptHash = promptHash({ mechanism: "rules", version: 1 });
  readonly supersedeAt = 0.5;

  /** The revision stands in for a model revision, so tests can change it. */
  constructor(readonly revision = "rules-1") {}

  judge(spans: readonly Span[]): Promise<SpanJudgment[]> {
    return Promise.resolve(spans.map((span) => {
      const role = ROLE_CUES.find(([, cue]) => cue.test(span.text))?.[0] ?? "none";
      return {
        role,
        outcome: OUTCOME_CUES.find(([, cue]) => cue.test(span.text))?.[0] ?? "open",
        changingFacts: CHANGING.test(span.text),
        score: role === "none" ? 0 : 1,
      };
    }));
  }

  supersedes(pairs: readonly SpanPair[]): Promise<number[]> {
    return Promise.resolve(pairs.map(({ older, newer }) => (CHANGE_MARKERS.test(newer.text) ? overlap(older.text, newer.text) : 0)));
  }

  relevance(cue: string, spans: readonly Span[]): Promise<number[]> {
    return Promise.resolve(spans.map((span) => overlap(cue, span.text)));
  }
}
