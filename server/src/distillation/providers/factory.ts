// From a provider name, a base URL and a key to a client that can be called.

import { AnthropicMessagesClient } from "./anthropic.js";
import { effectiveBaseUrl, PROVIDER_PRESETS, type ConfiguredProviderName } from "./catalog.js";
import { ProviderRequestError } from "./errors.js";
import { GeminiClient } from "./gemini.js";
import type { FetchLike } from "./http.js";
import { ModelDistillationProvider } from "./model-provider.js";
import { OpenAiCompatibleClient } from "./openai-compatible.js";
import type { ChatClient, TokenPricing } from "./types.js";

export interface ConnectionConfig {
  provider: ConfiguredProviderName;
  baseUrl: string | null;
  apiKey: string | null;
}

export interface FactoryOptions {
  pricing?: TokenPricing;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

/** What the operator says a million tokens cost, the same figure for every hosted provider. */
export function pricingFromEnv(env: Record<string, string | undefined> = process.env): TokenPricing {
  return {
    inputCentsPerMillionTokens: Number(env.MEMOAR_DISTILLATION_INPUT_CENTS_PER_MTOK ?? 500),
    outputCentsPerMillionTokens: Number(env.MEMOAR_DISTILLATION_OUTPUT_CENTS_PER_MTOK ?? 2500),
  };
}

export function createChatClient(config: ConnectionConfig, options: FactoryOptions = {}): ChatClient {
  const preset = PROVIDER_PRESETS[config.provider];
  const baseUrl = effectiveBaseUrl(config.provider, config.baseUrl);
  if (!baseUrl) throw new ProviderRequestError(`${preset.label} needs a base URL.`, null, null);
  if (preset.keyRequired && !config.apiKey) throw new ProviderRequestError(`${preset.label} needs an API key.`, null, null);
  const free = { inputCentsPerMillionTokens: 0, outputCentsPerMillionTokens: 0 };
  const pricing = preset.local ? free : options.pricing ?? pricingFromEnv();
  const common = { baseUrl, apiKey: config.apiKey, pricing, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) };
  if (preset.shape === "anthropic") {
    return new AnthropicMessagesClient(config.apiKey ?? "", pricing.inputCentsPerMillionTokens, pricing.outputCentsPerMillionTokens, {
      baseUrl, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
  }
  if (preset.shape === "gemini") return new GeminiClient(common);
  return new OpenAiCompatibleClient({
    ...common,
    completionTokensField: config.provider === "openai" ? "max_completion_tokens" : "max_tokens",
  });
}

export function createDistillationProvider(config: ConnectionConfig & { model: string | null }, options: FactoryOptions = {}): ModelDistillationProvider {
  return new ModelDistillationProvider(createChatClient(config, options), config.model, PROVIDER_PRESETS[config.provider].local);
}
