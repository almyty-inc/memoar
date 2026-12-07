// Anthropic's Messages API, through its SDK.

import Anthropic from "@anthropic-ai/sdk";
import { httpFailure, networkFailure } from "./errors.js";
import type { FetchLike } from "./http.js";
import { costCents, DEFAULT_TIMEOUT_MS, type ChatClient, type ProviderModel, type TokenPricing } from "./types.js";

type MessageInput = Parameters<ChatClient["createMessage"]>[0];

export interface AnthropicClientOptions {
  baseUrl?: string | null;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export class AnthropicMessagesClient implements ChatClient {
  private readonly client: Anthropic;
  private readonly pricing: TokenPricing;
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    inputCentsPerMillionTokens = 500,
    outputCentsPerMillionTokens = 2500,
    options: AnthropicClientOptions = {},
  ) {
    this.pricing = { inputCentsPerMillionTokens, outputCentsPerMillionTokens };
    this.baseUrl = options.baseUrl ?? "https://api.anthropic.com";
    const fetchImpl = options.fetchImpl;
    this.client = new Anthropic({
      apiKey,
      baseURL: this.baseUrl,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      // A redirect would carry the key somewhere the base URL check never saw.
      fetch: (url: string | URL | Request, init?: RequestInit) => (fetchImpl ?? fetch)(String(url instanceof Request ? url.url : url), { ...init, redirect: "error" }),
    });
  }

  /** The SDK's errors, said the way every other provider's are. */
  private plain(error: unknown): unknown {
    if (error instanceof Anthropic.APIConnectionTimeoutError) {
      return networkFailure(this.baseUrl, Object.assign(new Error("timeout"), { name: "TimeoutError" }), DEFAULT_TIMEOUT_MS);
    }
    if (error instanceof Anthropic.APIConnectionError) return networkFailure(this.baseUrl, error, DEFAULT_TIMEOUT_MS);
    if (error instanceof Anthropic.APIError && typeof error.status === "number") return httpFailure(error.status, error.error, this.apiKey);
    return error;
  }

  async createMessage(input: MessageInput): Promise<{ text: string; inputTokens: number; outputTokens: number; costCents: number }> {
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create({
        model: input.model,
        max_tokens: input.maxTokens,
        system: input.system,
        messages: [{ role: "user", content: input.prompt }],
      });
    } catch (error) {
      throw this.plain(error);
    }
    if (response.stop_reason === "refusal") throw new Error("distillation_model_refused");
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");
    const inputTokens = response.usage.input_tokens;
    const outputTokens = response.usage.output_tokens;
    return { text, inputTokens, outputTokens, costCents: costCents(inputTokens, outputTokens, this.pricing) };
  }

  async listModels(): Promise<ProviderModel[]> {
    const models: ProviderModel[] = [];
    try {
      for await (const model of this.client.models.list({ limit: 100 }, { maxRetries: 0 })) {
        models.push(model.display_name ? { id: model.id, label: model.display_name } : { id: model.id });
      }
    } catch (error) {
      throw this.plain(error);
    }
    return models;
  }
}
