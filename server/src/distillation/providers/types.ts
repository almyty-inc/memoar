// What every provider client can do, whatever its wire shape.

import type { AnthropicClientPort } from "../../distillation.types.js";
import type { FetchLike } from "./http.js";

export interface ProviderModel {
  id: string;
  label?: string;
}

/** What a distillation costs, in cents per million tokens. */
export interface TokenPricing {
  inputCentsPerMillionTokens: number;
  outputCentsPerMillionTokens: number;
}

export interface ChatClient extends AnthropicClientPort {
  /**
   * True when the client asks for JSON mode that only allows an object at the
   * top level, so the notes come back as `{"notes": [...]}`.
   */
  readonly jsonEnvelope?: boolean;
  listModels(): Promise<ProviderModel[]>;
}

export interface ClientOptions {
  baseUrl: string;
  apiKey: string | null;
  pricing: TokenPricing;
  fetchImpl?: FetchLike;
  /** How long one request may take before it is given up on. */
  timeoutMs?: number;
}

/** Charged cost, at least a cent unless the provider is free. */
export function costCents(inputTokens: number, outputTokens: number, pricing: TokenPricing): number {
  const exact = (inputTokens * pricing.inputCentsPerMillionTokens + outputTokens * pricing.outputCentsPerMillionTokens) / 1_000_000;
  if (pricing.inputCentsPerMillionTokens === 0 && pricing.outputCentsPerMillionTokens === 0) return 0;
  return Math.max(1, Math.ceil(exact));
}

export const DEFAULT_TIMEOUT_MS = 120_000;
