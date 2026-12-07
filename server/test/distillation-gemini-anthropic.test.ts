import { describe, expect, it, vi } from "vitest";
import { AnthropicMessagesClient } from "../src/distillation/providers/anthropic.js";
import { GeminiClient } from "../src/distillation/providers/gemini.js";
import { parseDistilledNotes } from "../src/distillation/providers/model-provider.js";

const KEY = "test-key-not-real-1111";
const PRICING = { inputCentsPerMillionTokens: 100, outputCentsPerMillionTokens: 200 };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recorder(...responses: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    const next = responses.shift();
    return next ? Promise.resolve(next) : Promise.reject(new Error("no response queued"));
  });
  return { calls, fetchImpl };
}

function headerOf(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

describe("the Gemini client", () => {
  const base = "https://generativelanguage.example.test/v1beta";

  it("posts generateContent with a system instruction, JSON mime type and the key in a header", async () => {
    const { calls, fetchImpl } = recorder(json(200, {
      candidates: [{ content: { parts: [{ text: "thinking", thought: true }, { text: "[]" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
    }));
    const client = new GeminiClient({ baseUrl: base, apiKey: KEY, pricing: PRICING, fetchImpl });

    const result = await client.createMessage({ model: "models/gemini-test", maxTokens: 500, system: "sys", prompt: "user", json: true });

    const call = calls[0]!;
    expect(call.url, "the model goes in the path, without the models/ prefix twice").toBe(`${base}/models/gemini-test:generateContent`);
    expect(call.url, "the key stays out of the URL").not.toContain(KEY);
    expect(headerOf(call.init, "x-goog-api-key")).toBe(KEY);
    expect(JSON.parse(call.init.body as string)).toEqual({
      systemInstruction: { parts: [{ text: "sys" }] },
      contents: [{ role: "user", parts: [{ text: "user" }] }],
      generationConfig: { maxOutputTokens: 500, responseMimeType: "application/json" },
    });
    expect(result).toEqual({ text: "[]", inputTokens: 800, outputTokens: 50, costCents: 1 });
  });

  it("treats a safety stop as a refusal", async () => {
    const { fetchImpl } = recorder(json(200, { candidates: [{ finishReason: "SAFETY" }] }));
    const client = new GeminiClient({ baseUrl: base, apiKey: KEY, pricing: PRICING, fetchImpl });

    await expect(client.createMessage({ model: "g", maxTokens: 1, system: "s", prompt: "p" })).rejects.toThrow("distillation_model_refused");
  });

  it("lists only the models that can generate content", async () => {
    const { calls, fetchImpl } = recorder(json(200, {
      models: [
        { name: "models/gemini-b", displayName: "Gemini B", supportedGenerationMethods: ["generateContent", "countTokens"] },
        { name: "models/embedding-x", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-a", supportedGenerationMethods: ["generateContent"] },
      ],
    }));
    const client = new GeminiClient({ baseUrl: base, apiKey: KEY, pricing: PRICING, fetchImpl });

    expect(await client.listModels()).toEqual([{ id: "gemini-a" }, { id: "gemini-b", label: "Gemini B" }]);
    expect(calls[0]!.url).toBe(`${base}/models?pageSize=1000`);
  });

  it("reports Google's own error message", async () => {
    const { fetchImpl } = recorder(json(400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }));
    const client = new GeminiClient({ baseUrl: base, apiKey: KEY, pricing: PRICING, fetchImpl });

    await expect(client.listModels()).rejects.toThrow(/rejected the request\. The provider said: API key not valid/u);
  });
});

describe("the Anthropic client", () => {
  it("sends the Messages request to the base URL with the key header", async () => {
    const { calls, fetchImpl } = recorder(json(200, {
      id: "msg_1", type: "message", role: "assistant", model: "claude-test", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: "[]" }], usage: { input_tokens: 10, output_tokens: 2 },
    }));
    const client = new AnthropicMessagesClient(KEY, 100, 200, { baseUrl: "https://anthropic.example.test", fetchImpl });

    const result = await client.createMessage({ model: "claude-test", maxTokens: 64, system: "sys", prompt: "user" });

    expect(calls[0]!.url).toBe("https://anthropic.example.test/v1/messages");
    expect(headerOf(calls[0]!.init, "x-api-key")).toBe(KEY);
    expect(calls[0]!.init.redirect).toBe("error");
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ model: "claude-test", max_tokens: 64, system: "sys", messages: [{ role: "user", content: "user" }] });
    expect(result).toEqual({ text: "[]", inputTokens: 10, outputTokens: 2, costCents: 1 });
  });

  it("lists models through the models endpoint", async () => {
    const { calls, fetchImpl } = recorder(json(200, {
      data: [{ type: "model", id: "claude-a", display_name: "Claude A", created_at: "2026-01-01T00:00:00Z" }],
      has_more: false, first_id: "claude-a", last_id: "claude-a",
    }));
    const client = new AnthropicMessagesClient(KEY, 100, 200, { baseUrl: "https://anthropic.example.test", fetchImpl });

    expect(await client.listModels()).toEqual([{ id: "claude-a", label: "Claude A" }]);
    expect(calls[0]!.url).toMatch(/^https:\/\/anthropic\.example\.test\/v1\/models/u);
  });

  it("maps an authentication error to plain words", async () => {
    const { fetchImpl } = recorder(json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    const client = new AnthropicMessagesClient(KEY, 100, 200, { baseUrl: "https://anthropic.example.test", fetchImpl });

    await expect(client.listModels()).rejects.toThrow(/did not accept the API key\. The provider said: invalid x-api-key/u);
  });
});

describe("reading notes out of a model's answer", () => {
  const note = { topic: "t", kind: "decision", markdown: "m", turnStart: 0, turnEnd: 0 };

  it("accepts a bare array, a notes envelope and a fenced block", () => {
    expect(parseDistilledNotes(JSON.stringify([note]))).toEqual([note]);
    expect(parseDistilledNotes(JSON.stringify({ notes: [note] }))).toEqual([note]);
    expect(parseDistilledNotes(`\`\`\`json\n${JSON.stringify([note])}\n\`\`\``)).toEqual([note]);
    expect(parseDistilledNotes("{\"other\": 1}")).toEqual([]);
  });
});
