// The models a distillation can be asked of, and the one that refuses.
// Split out of distillation.ts, which was over the file-size rule. Each wire
// shape lives in distillation/providers/, and this file is where they are
// reached from.

import type { DistillationProvider, DistillationResult } from "./distillation.types.js";
import { AnthropicMessagesClient } from "./distillation/providers/anthropic.js";
import { isProviderName, PROVIDER_PRESETS } from "./distillation/providers/catalog.js";
import { createChatClient, pricingFromEnv } from "./distillation/providers/factory.js";
import { ModelDistillationProvider } from "./distillation/providers/model-provider.js";
import type { AnthropicClientPort } from "./distillation.types.js";

export { AnthropicMessagesClient } from "./distillation/providers/anthropic.js";
export { ModelDistillationProvider, parseDistilledNotes } from "./distillation/providers/model-provider.js";
export { createChatClient, createDistillationProvider } from "./distillation/providers/factory.js";
export { DISTILLATION_PROVIDERS, PROVIDER_PRESETS, type DistillationProviderName } from "./distillation/providers/catalog.js";

/** The model Anthropic distillation used before a model could be chosen, kept for accounts that never chose one. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5";

export class AnthropicDistillationProvider extends ModelDistillationProvider {
  constructor(client: AnthropicClientPort, model = DEFAULT_ANTHROPIC_MODEL) {
    super(client, model);
  }
}

/**
 * The operator's provider, from the environment.
 *
 * MEMOAR_DISTILLATION_PROVIDER names any provider an account can choose. The
 * key comes from MEMOAR_DISTILLATION_API_KEY or the provider's own variable
 * (ANTHROPIC_API_KEY, OPENAI_API_KEY and so on), the address from
 * MEMOAR_DISTILLATION_BASE_URL or the preset, and the model from
 * MEMOAR_DISTILLATION_MODEL. Only Anthropic has a default model, because it
 * had one before the others existed.
 */
export function distillationProviderFromEnv(env: Record<string, string | undefined> = process.env): DistillationProvider {
  const kind = env.MEMOAR_DISTILLATION_PROVIDER ?? "disabled";
  if (kind === "disabled") return new DisabledDistillationProvider();
  if (!isProviderName(kind)) throw new Error(`Unknown MEMOAR_DISTILLATION_PROVIDER: ${kind}`);
  if (kind === "none") return new DisabledDistillationProvider();
  const preset = PROVIDER_PRESETS[kind];
  const apiKey = env.MEMOAR_DISTILLATION_API_KEY || (preset.keyEnv ? env[preset.keyEnv] : undefined) || null;
  if (preset.keyRequired && !apiKey) {
    throw new Error(`${preset.keyEnv ?? "MEMOAR_DISTILLATION_API_KEY"} is required when MEMOAR_DISTILLATION_PROVIDER=${kind}`);
  }
  const baseUrl = env.MEMOAR_DISTILLATION_BASE_URL || null;
  if (!baseUrl && !preset.defaultBaseUrl) throw new Error(`MEMOAR_DISTILLATION_BASE_URL is required when MEMOAR_DISTILLATION_PROVIDER=${kind}`);
  const pricing = pricingFromEnv(env);
  if (kind === "anthropic") {
    const client = new AnthropicMessagesClient(apiKey ?? "", pricing.inputCentsPerMillionTokens, pricing.outputCentsPerMillionTokens, { baseUrl });
    return new AnthropicDistillationProvider(client, env.MEMOAR_DISTILLATION_MODEL ?? DEFAULT_ANTHROPIC_MODEL);
  }
  const model = env.MEMOAR_DISTILLATION_MODEL;
  if (!model) throw new Error(`MEMOAR_DISTILLATION_MODEL is required when MEMOAR_DISTILLATION_PROVIDER=${kind}`);
  return new ModelDistillationProvider(createChatClient({ provider: kind, baseUrl, apiKey }, { pricing }), model, preset.local);
}

export class DisabledDistillationProvider implements DistillationProvider {
  estimateCostCents(): number { return Number.MAX_SAFE_INTEGER; }
  distill(): Promise<DistillationResult> { return Promise.reject(new Error("distillation_provider_unconfigured")); }
}
