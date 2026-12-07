// Google's Gemini API, which has its own request and response shape.

import { field, numberField, requestJson, type FetchLike } from "./http.js";
import { costCents, DEFAULT_TIMEOUT_MS, type ChatClient, type ClientOptions, type ProviderModel, type TokenPricing } from "./types.js";

type MessageInput = Parameters<ChatClient["createMessage"]>[0];

/** Gemini names a model `models/gemini-x`. People and the request path use `gemini-x`. */
function bareModelId(name: string): string {
  return name.startsWith("models/") ? name.slice("models/".length) : name;
}

export class GeminiClient implements ChatClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly pricing: TokenPricing;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/u, "");
    this.apiKey = options.apiKey;
    this.pricing = options.pricing;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private headers(): Record<string, string> {
    // The header rather than `?key=`, so the key stays out of URLs and logs.
    return this.apiKey ? { "x-goog-api-key": this.apiKey } : {};
  }

  async createMessage(input: MessageInput): Promise<{ text: string; inputTokens: number; outputTokens: number; costCents: number }> {
    const response = await requestJson(this.fetchImpl, {
      url: `${this.baseUrl}/models/${encodeURIComponent(bareModelId(input.model))}:generateContent`,
      method: "POST",
      headers: this.headers(),
      timeoutMs: this.timeoutMs,
      secret: this.apiKey,
      body: {
        systemInstruction: { parts: [{ text: input.system }] },
        contents: [{ role: "user", parts: [{ text: input.prompt }] }],
        generationConfig: {
          maxOutputTokens: input.maxTokens,
          ...(input.json ? { responseMimeType: "application/json" } : {}),
        },
      },
    });
    const blocked = field(field(response, "promptFeedback"), "blockReason");
    const candidates = field(response, "candidates");
    const candidate: unknown = Array.isArray(candidates) ? candidates[0] : undefined;
    const finish = field(candidate, "finishReason");
    if (typeof blocked === "string" || finish === "SAFETY" || finish === "PROHIBITED_CONTENT" || finish === "BLOCKLIST") {
      throw new Error("distillation_model_refused");
    }
    const parts = field(field(candidate, "content"), "parts");
    const text = Array.isArray(parts)
      ? parts.map((part) => field(part, "thought") === true ? "" : field(part, "text")).filter((value): value is string => typeof value === "string").join("")
      : "";
    const usage = field(response, "usageMetadata");
    const inputTokens = numberField(usage, "promptTokenCount");
    const outputTokens = numberField(usage, "candidatesTokenCount") + numberField(usage, "thoughtsTokenCount");
    return { text, inputTokens, outputTokens, costCents: costCents(inputTokens, outputTokens, this.pricing) };
  }

  async listModels(): Promise<ProviderModel[]> {
    const response = await requestJson(this.fetchImpl, {
      url: `${this.baseUrl}/models?pageSize=1000`,
      headers: this.headers(),
      timeoutMs: Math.min(this.timeoutMs, 20_000),
      secret: this.apiKey,
    });
    const entries = field(response, "models");
    if (!Array.isArray(entries)) return [];
    const models: ProviderModel[] = [];
    for (const entry of entries) {
      const name = field(entry, "name");
      const methods = field(entry, "supportedGenerationMethods");
      // Embedding and image models are listed too and cannot distill.
      if (typeof name !== "string" || (Array.isArray(methods) && !methods.includes("generateContent"))) continue;
      const label = field(entry, "displayName");
      models.push(typeof label === "string" && label ? { id: bareModelId(name), label } : { id: bareModelId(name) });
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }
}
