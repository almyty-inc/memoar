// The OpenAI chat completions shape, which OpenAI, Mistral, Groq, OpenRouter,
// DeepSeek, Together, Ollama and LM Studio all speak.

import { ProviderRequestError } from "./errors.js";
import { field, numberField, requestJson, type FetchLike } from "./http.js";
import { costCents, DEFAULT_TIMEOUT_MS, type ChatClient, type ClientOptions, type ProviderModel, type TokenPricing } from "./types.js";

type MessageInput = Parameters<ChatClient["createMessage"]>[0];

export class OpenAiCompatibleClient implements ChatClient {
  readonly jsonEnvelope = true;
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly pricing: TokenPricing;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly tokensField: "max_tokens" | "max_completion_tokens";
  /** Set once the server has refused `response_format`, so it is not asked twice. */
  private jsonModeRefused = false;

  constructor(options: ClientOptions & {
    /** OpenAI's newer models refuse `max_tokens` and want `max_completion_tokens`. */
    completionTokensField?: "max_tokens" | "max_completion_tokens";
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/u, "");
    this.apiKey = options.apiKey;
    this.pricing = options.pricing;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.tokensField = options.completionTokensField ?? "max_tokens";
  }

  private headers(): Record<string, string> {
    // Local runners need no key, and an empty bearer token is refused by some.
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }

  private send(input: MessageInput, json: boolean): Promise<unknown> {
    return requestJson(this.fetchImpl, {
      url: `${this.baseUrl}/chat/completions`,
      method: "POST",
      headers: this.headers(),
      timeoutMs: this.timeoutMs,
      secret: this.apiKey,
      body: {
        model: input.model,
        [this.tokensField]: input.maxTokens,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.prompt },
        ],
        ...(json ? { response_format: { type: "json_object" } } : {}),
      },
    });
  }

  async createMessage(input: MessageInput): Promise<{ text: string; inputTokens: number; outputTokens: number; costCents: number }> {
    const wantsJson = Boolean(input.json) && !this.jsonModeRefused;
    let response: unknown;
    try {
      response = await this.send(input, wantsJson);
    } catch (error) {
      // Not every server behind this shape has JSON mode. A 400 or 422 to a
      // request that asked for it is retried once without, and the notes are
      // then parsed out of plain text.
      const refusedJson = wantsJson && error instanceof ProviderRequestError && (error.status === 400 || error.status === 422);
      if (!refusedJson) throw error;
      this.jsonModeRefused = true;
      response = await this.send(input, false);
    }
    const choices = field(response, "choices");
    const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
    const message = field(choice, "message");
    const refusal = field(message, "refusal");
    if ((typeof refusal === "string" && refusal) || field(choice, "finish_reason") === "content_filter") {
      throw new Error("distillation_model_refused");
    }
    const content = field(message, "content");
    const text = typeof content === "string" ? content : "";
    const usage = field(response, "usage");
    const inputTokens = numberField(usage, "prompt_tokens");
    const outputTokens = numberField(usage, "completion_tokens");
    return { text, inputTokens, outputTokens, costCents: costCents(inputTokens, outputTokens, this.pricing) };
  }

  async listModels(): Promise<ProviderModel[]> {
    const response = await requestJson(this.fetchImpl, {
      url: `${this.baseUrl}/models`,
      headers: this.headers(),
      timeoutMs: Math.min(this.timeoutMs, 20_000),
      secret: this.apiKey,
    });
    const data = field(response, "data") ?? field(response, "models");
    if (!Array.isArray(data)) return [];
    const models: ProviderModel[] = [];
    for (const entry of data) {
      const id = field(entry, "id");
      if (typeof id !== "string" || !id) continue;
      const name = field(entry, "name") ?? field(entry, "display_name");
      models.push(typeof name === "string" && name && name !== id ? { id, label: name } : { id });
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }
}
