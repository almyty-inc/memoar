// Distillation through any chat client: one prompt, one JSON contract.

import type { ArchivedSession } from "../../archive-store.js";
import type { AnthropicClientPort, DistillationProvider, DistillationResult, DistilledNoteDraft } from "../../distillation.types.js";

/** The contract every provider is held to: a JSON array of cited notes. */
export const DISTILLATION_SYSTEM_PROMPT =
  "Extract durable project memory. Return a JSON array with topic, kind, markdown, turnStart, and turnEnd. Every note must cite its source turn span.";

/**
 * The same contract for JSON modes that only allow an object at the top
 * level. The notes are identical, and only the wrapping differs.
 */
export const DISTILLATION_ENVELOPE_PROMPT =
  "Extract durable project memory. Return a JSON object {\"notes\": [...]} where each note has topic, kind, markdown, turnStart, and turnEnd. kind is one of decision, solution, environment, convention. Every note must cite its source turn span.";

function isNote(value: unknown): value is DistilledNoteDraft {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.topic === "string" && typeof record.markdown === "string" && typeof record.turnStart === "number" && typeof record.turnEnd === "number"
    && (record.kind === "decision" || record.kind === "solution" || record.kind === "environment" || record.kind === "convention");
}

/**
 * The notes in a model's answer: a bare array, or one wrapped in `notes`,
 * with or without a Markdown code fence around it.
 */
export function parseDistilledNotes(text: string): DistilledNoteDraft[] {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "");
  const parsed = JSON.parse(cleaned) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as Record<string, unknown>).notes)
      ? (parsed as { notes: unknown[] }).notes
      : [];
  return list.filter(isNote);
}

export class ModelDistillationProvider implements DistillationProvider {
  constructor(
    private readonly client: AnthropicClientPort & { readonly jsonEnvelope?: boolean },
    private readonly model: string | null,
    /** Local runners cost the account nothing, so they reserve no budget. */
    private readonly free = false,
  ) {}

  estimateCostCents(session: ArchivedSession): number {
    if (this.free) return 0;
    const characters = session.turns.reduce((sum, turn) => sum + turn.blocks.reduce((blockSum, block) => blockSum + (block.text?.length ?? 0), 0), 0);
    return Math.max(1, Math.ceil(characters / 12_000));
  }

  async distill(session: ArchivedSession, maximumCostCents: number): Promise<DistillationResult> {
    if (!this.model) throw new Error("No model is chosen. Pick one in the distillation settings.");
    const response = await this.client.createMessage({
      model: this.model,
      maxTokens: this.free ? 4_000 : Math.min(4_000, maximumCostCents * 400),
      system: this.client.jsonEnvelope ? DISTILLATION_ENVELOPE_PROMPT : DISTILLATION_SYSTEM_PROMPT,
      prompt: JSON.stringify({ id: session.id, workspace: session.workspace.path, turns: session.turns }),
      json: true,
    });
    const notes = parseDistilledNotes(response.text);
    return { notes, inputTokens: response.inputTokens, outputTokens: response.outputTokens, costCents: response.costCents };
  }
}
