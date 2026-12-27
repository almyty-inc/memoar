import type { Turn } from "../../canonical/src/generated.js";
import { stringValue } from "./common.js";
import { anthropicUsage, NO_TOKENS } from "./tokens.js";

/**
 * The usage of each API message in a Claude Code transcript, counted once.
 *
 * Claude Code writes one line per content block of a response, and every line
 * of one response repeats its `message.id` and its `usage`. On the machine this
 * was checked on, 14,682 of 25,240 responses spanned several lines, and only
 * one of them disagreed with itself, its last line having the larger output
 * count. So the usage of a message is the one on its last line, and it is
 * given to the first turn that message produced, the others getting zero.
 * Summing every line instead would count a thinking block, a reply and a tool
 * call written for one request as three requests.
 *
 * A line with no `message.id` is counted on its own, since nothing ties it to
 * another.
 *
 * Read in one pass: the first turn of a message takes its own line's usage,
 * and each later line of the same message that carries usage replaces it.
 * That ends on the last line's usage without holding every record until the
 * end of the file.
 */
export class ClaudeCodeUsage {
  private readonly firstTurn = new Map<string, Turn>();

  /** Gives the turn of this message line its usage. Only an assistant turn carries tokens. */
  apply(message: Record<string, unknown>, turn: Turn): void {
    const usage = anthropicUsage(message.usage);
    const id = stringValue(message, "id");
    const first = id ? this.firstTurn.get(id) : undefined;
    if (!first) {
      if (id) this.firstTurn.set(id, turn);
      if (turn.tokens) turn.tokens = { ...(usage ?? NO_TOKENS) };
      return;
    }
    if (usage && first.tokens) first.tokens = { ...usage };
  }
}

/**
 * The working directory and branch a transcript records.
 *
 * Read from the first message line, as before, and otherwise from the first
 * line of any kind that names one. A transcript whose first message line
 * carries no `cwd` used to give its own file path as the workspace.
 */
export class ClaudeCodeWorkspace {
  private cwd: string | null = null;
  private branch: string | null = null;

  see(record: Record<string, unknown>): void {
    this.cwd ||= stringValue(record, "cwd") || null;
    this.branch ||= stringValue(record, "gitBranch") || null;
  }

  of(first: Record<string, unknown>): { cwd: string | null; branch: string | null } {
    return { cwd: stringValue(first, "cwd") || this.cwd, branch: stringValue(first, "gitBranch") || this.branch };
  }
}