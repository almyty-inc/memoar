import { createHash } from "node:crypto";
import type { Outcome, SpanRole } from "./types.js";

/**
 * The typed questions a decider answers about a span. They are statements a
 * span can be scored against, not prompts for generation: an encoder scores
 * the pair (statement, span), and the highest-scoring statement is the answer.
 *
 * Written in English because the pair models read every script against
 * English statements well. The spans themselves stay in whatever language
 * they were written in, and nothing is translated.
 *
 * Changing a statement changes the prompt hash, which judges every span again.
 */
export const ROLE_STATEMENTS: Readonly<Record<SpanRole, string>> = {
  decision: "A decision was made here: what was chosen, and why.",
  constraint: "A rule or limit that must be followed: something that must always, or must never, be done.",
  fact: "A lasting fact about the project, the system or the environment: how something works, or where something lives.",
  preference: "The user states how they want the work done: a preference, a style, or a standing instruction.",
  none: "Routine progress, tool output, acknowledgements or small talk, with nothing worth remembering.",
};

export const OUTCOME_STATEMENTS: Readonly<Record<Outcome, string>> = {
  worked: "The approach worked: it succeeded, was fixed, passed its tests or was merged.",
  failed: "The approach failed: an error, a crash, a regression, or something that did not work.",
  abandoned: "The approach was abandoned, reverted or dropped in favour of another.",
  open: "The question is still open and unresolved.",
};

export const CHANGING_STATEMENT =
  "This depends on facts that change over time: versions, current status, counts, prices, dates or what is deployed right now.";

/** Reads a pair (older, newer) as the question whether the newer replaces the older. */
export function supersedeQuery(newer: string): string {
  return `This replaces, reverses or contradicts the following: ${newer}`;
}

/**
 * A stable digest of the questions and of the decider's own parameters.
 * Two deciders with the same questions and different thresholds judge
 * differently, so the thresholds are part of the hash.
 */
export function promptHash(parameters: Readonly<Record<string, number | string | boolean>>): string {
  const body = JSON.stringify({
    roles: ROLE_STATEMENTS,
    outcomes: OUTCOME_STATEMENTS,
    changing: CHANGING_STATEMENT,
    supersede: supersedeQuery(""),
    parameters: Object.fromEntries(Object.entries(parameters).sort(([left], [right]) => left.localeCompare(right))),
  });
  return createHash("sha256").update(body).digest("hex").slice(0, 32);
}

/** The index of the largest value. Ties go to the first. */
export function argmax(values: readonly number[]): number {
  let best = 0;
  for (let index = 1; index < values.length; index += 1) if (values[index]! > values[best]!) best = index;
  return best;
}
