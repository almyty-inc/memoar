// What a distillation is, and what a provider must be able to do.
// Split out of distillation.ts, which was over the file-size rule.

import type { ArchivedSession } from "./archive-store.js";

export interface DistilledNoteDraft {
  topic: string;
  kind: "decision" | "solution" | "environment" | "convention";
  markdown: string;
  turnStart: number;
  turnEnd: number;
}

export interface DistillationResult {
  notes: DistilledNoteDraft[];
  inputTokens: number;
  outputTokens: number;
  costCents: number;
}

export interface DistillationProvider {
  estimateCostCents(session: ArchivedSession): number;
  distill(session: ArchivedSession, maximumCostCents: number): Promise<DistillationResult>;
}

/**
 * One request to a language model. Named for the provider it was first written
 * for, and now what every provider client implements. `json` asks for the
 * provider's JSON mode where it has one.
 */
export interface AnthropicClientPort {
  createMessage(input: { model: string; maxTokens: number; system: string; prompt: string; json?: boolean }): Promise<{
    text: string;
    inputTokens: number;
    outputTokens: number;
    costCents: number;
  }>;
}
