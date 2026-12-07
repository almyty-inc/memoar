import { describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleClient } from "../src/distillation/providers/openai-compatible.js";
import { ProviderRequestError } from "../src/distillation/providers/errors.js";
import { ModelDistillationProvider } from "../src/distillation/providers/model-provider.js";
import { TEST_SESSION } from "./fixtures/archive.js";

const KEY = "test-key-not-real-0000";
const PRICING = { inputCentsPerMillionTokens: 100, outputCentsPerMillionTokens: 200 };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function completion(content: string, extra: Record<string, unknown> = {}): Response {
  return json(200, {
    choices: [{ index: 0, message: { role: "assistant", content, ...extra }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1000, completion_tokens: 50 },
  });
}

type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

function recorder(...responses: Response[]) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {}, body: init?.body ? JSON.parse(init.body as string) as Record<string, unknown> : {} });
    const next = responses.shift();
    return next ? Promise.resolve(next) : Promise.reject(new Error("no response queued"));
  });
  return { calls, fetchImpl };
}

describe("the OpenAI-compatible client", () => {
  it("sends a chat completion with the system prompt, JSON mode and a bearer key", async () => {
    const { calls, fetchImpl } = recorder(completion("{\"notes\": []}"));
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1/", apiKey: KEY, pricing: PRICING, fetchImpl });

    const result = await client.createMessage({ model: "some-model", maxTokens: 300, system: "sys", prompt: "user text", json: true });

    const call = calls[0]!;
    expect(call.url).toBe("https://api.example.test/v1/chat/completions");
    expect(call.init.method).toBe("POST");
    expect((call.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(call.init.redirect, "a redirect must not carry the key elsewhere").toBe("error");
    expect(call.body).toEqual({
      model: "some-model",
      max_tokens: 300,
      messages: [{ role: "system", content: "sys" }, { role: "user", content: "user text" }],
      response_format: { type: "json_object" },
    });
    expect(result).toEqual({ text: "{\"notes\": []}", inputTokens: 1000, outputTokens: 50, costCents: 1 });
  });

  it("uses max_completion_tokens where the provider asks for it", async () => {
    const { calls, fetchImpl } = recorder(completion("ok"));
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1", apiKey: KEY, pricing: PRICING, fetchImpl, completionTokensField: "max_completion_tokens" });

    await client.createMessage({ model: "m", maxTokens: 16, system: "s", prompt: "p" });

    expect(calls[0]!.body.max_completion_tokens).toBe(16);
    expect(calls[0]!.body).not.toHaveProperty("max_tokens");
    expect(calls[0]!.body, "no JSON mode unless asked").not.toHaveProperty("response_format");
  });

  it("sends no authorization header when there is no key, as for a local runner", async () => {
    const { calls, fetchImpl } = recorder(completion("ok"));
    const client = new OpenAiCompatibleClient({ baseUrl: "http://localhost:11434/v1", apiKey: null, pricing: { inputCentsPerMillionTokens: 0, outputCentsPerMillionTokens: 0 }, fetchImpl });

    const result = await client.createMessage({ model: "llama", maxTokens: 16, system: "s", prompt: "p" });

    expect(calls[0]!.init.headers).not.toHaveProperty("authorization");
    expect(result.costCents, "a local model costs nothing").toBe(0);
  });

  it("retries without JSON mode when the server refuses it, and stops asking", async () => {
    const { calls, fetchImpl } = recorder(
      json(400, { error: { message: "'response_format.type' must be 'json_schema'" } }),
      completion("[]"),
      completion("[]"),
    );
    const client = new OpenAiCompatibleClient({ baseUrl: "http://lm.example.test/v1", apiKey: null, pricing: PRICING, fetchImpl });

    await client.createMessage({ model: "m", maxTokens: 10, system: "s", prompt: "p", json: true });
    await client.createMessage({ model: "m", maxTokens: 10, system: "s", prompt: "p", json: true });

    expect(calls.map((call) => "response_format" in call.body)).toEqual([true, false, false]);
  });

  it("treats a refusal as a refusal", async () => {
    const { fetchImpl } = recorder(completion("", { refusal: "I can't help with that." }));
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1", apiKey: KEY, pricing: PRICING, fetchImpl });

    await expect(client.createMessage({ model: "m", maxTokens: 10, system: "s", prompt: "p" })).rejects.toThrow("distillation_model_refused");
  });

  it("lists models from GET /models, sorted", async () => {
    const { calls, fetchImpl } = recorder(json(200, { object: "list", data: [{ id: "zeta" }, { id: "alpha", name: "Alpha Model" }, { nope: true }] }));
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1", apiKey: KEY, pricing: PRICING, fetchImpl });

    expect(await client.listModels()).toEqual([{ id: "alpha", label: "Alpha Model" }, { id: "zeta" }]);
    expect(calls[0]!.url).toBe("https://api.example.test/v1/models");
    expect(calls[0]!.init.method).toBe("GET");
  });

  it("says what went wrong in plain words, without the key", async () => {
    const { fetchImpl } = recorder(json(401, { error: { message: `Incorrect API key provided: ${KEY}`, type: "invalid_request_error" } }));
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1", apiKey: KEY, pricing: PRICING, fetchImpl });

    const error = await client.listModels().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderRequestError);
    expect((error as ProviderRequestError).status).toBe(401);
    expect((error as Error).message).toMatch(/did not accept the API key\. The provider said: Incorrect API key provided/u);
    expect((error as Error).message).not.toContain(KEY);
  });

  it.each([
    [429, { error: "rate limited" }, /rate limiting this key/u],
    [404, { error: { message: "model not found" } }, /no such model or endpoint/u],
    [503, "upstream down", /failed on its side/u],
  ])("maps HTTP %i to a sentence a person can act on", async (status, body, expected) => {
    const response = typeof body === "string" ? new Response(body, { status }) : json(status, body);
    const { fetchImpl } = recorder(response);
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1", apiKey: KEY, pricing: PRICING, fetchImpl });

    await expect(client.createMessage({ model: "m", maxTokens: 1, system: "s", prompt: "p" })).rejects.toThrow(expected);
  });

  it("says when the address cannot be reached", async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError("fetch failed")));
    const client = new OpenAiCompatibleClient({ baseUrl: "http://localhost:1234/v1", apiKey: null, pricing: PRICING, fetchImpl });

    await expect(client.listModels()).rejects.toThrow(/Could not reach http:\/\/localhost:1234\. Check the base URL/u);
  });

  it("distills with the object-wrapped prompt and reads the notes back", async () => {
    const note = { topic: "builds", kind: "convention", markdown: "Run the gate before pushing.", turnStart: 0, turnEnd: 1 };
    const { calls, fetchImpl } = recorder(completion(JSON.stringify({ notes: [note, { topic: "missing fields" }] })));
    const client = new OpenAiCompatibleClient({ baseUrl: "https://api.example.test/v1", apiKey: KEY, pricing: PRICING, fetchImpl });

    const result = await new ModelDistillationProvider(client, "m").distill(TEST_SESSION, 10);

    expect(String((calls[0]!.body.messages as { content: string }[])[0]!.content)).toContain("{\"notes\": [...]}");
    expect(result.notes).toEqual([note]);
  });
});
