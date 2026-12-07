import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealCredential } from "../src/credentials.js";
import { DistillationConnectionDto } from "../src/distillation/connection.dto.js";
import { DistillationConnectionService } from "../src/distillation/connection.service.js";
import { mergeDistillationSettings } from "../src/distillation/tenant-settings.js";
import { assertBaseUrlAllowed, isPrivateAddress } from "../src/distillation/providers/url-guard.js";
import { DisabledDistillationProvider, ModelDistillationProvider, distillationProviderFromEnv } from "../src/distillation.js";
import { DevArchiveStore } from "../src/dev-archive-store.js";
import { UpdateDistillationSettingsDto } from "../src/settings.dto.js";
import { defaultDistillationSettings } from "../src/store/records.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";

async function errorsFor<T extends object>(type: new () => T, body: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(plainToInstance(type, body));
  return errors.map((error) => error.property);
}

const seal = (key: string) => `sealed:${key}`;

describe("the distillation settings body", () => {
  it("accepts every provider in the catalogue and a base URL", async () => {
    for (const provider of ["anthropic", "openai", "mistral", "groq", "openrouter", "deepseek", "together", "gemini", "ollama", "lmstudio", "openai-compatible", "none"]) {
      expect(await errorsFor(UpdateDistillationSettingsDto, { provider }), provider).toEqual([]);
    }
    expect(await errorsFor(UpdateDistillationSettingsDto, { baseUrl: "http://localhost:11434/v1" })).toEqual([]);
    expect(await errorsFor(UpdateDistillationSettingsDto, { baseUrl: null }), "null resets to the preset").toEqual([]);
  });

  it("refuses an unknown provider and a base URL that is not http", async () => {
    expect(await errorsFor(UpdateDistillationSettingsDto, { provider: "some-other-llm" })).toEqual(["provider"]);
    expect(await errorsFor(UpdateDistillationSettingsDto, { baseUrl: "ftp://example.test" })).toEqual(["baseUrl"]);
    expect(await errorsFor(UpdateDistillationSettingsDto, { baseUrl: "not a url" })).toEqual(["baseUrl"]);
  });

  it("asks a connection check for a real provider, not none", async () => {
    expect(await errorsFor(DistillationConnectionDto, { provider: "groq" })).toEqual([]);
    expect(await errorsFor(DistillationConnectionDto, { provider: "none" })).toEqual(["provider"]);
    expect(await errorsFor(DistillationConnectionDto, {})).toEqual(["provider"]);
  });
});

describe("updating distillation settings", () => {
  const anthropic = { ...defaultDistillationSettings(), provider: "anthropic" as const, model: "claude-x", sealedApiKey: "sealed:old" };

  it("drops the key, model and address when the provider changes without new ones", async () => {
    // One provider's key must not be sent to another provider's address.
    vi.stubEnv("MEMOAR_DISTILLATION_ALLOW_PRIVATE_BASE_URLS", "true");
    const next = await mergeDistillationSettings(anthropic, { provider: "ollama" }, seal);
    expect(next).toMatchObject({ provider: "ollama", sealedApiKey: null, model: null, baseUrl: null });
  });

  it("keeps them when the provider is resent unchanged", async () => {
    const next = await mergeDistillationSettings(anthropic, { provider: "anthropic", monthlyBudgetCents: 5 }, seal);
    expect(next).toMatchObject({ sealedApiKey: "sealed:old", model: "claude-x", monthlyBudgetCents: 5 });
  });

  it("needs a key for a hosted provider but not for a local one", async () => {
    await expect(mergeDistillationSettings(anthropic, { provider: "openai" }, seal)).rejects.toThrow(BadRequestException);
    await expect(mergeDistillationSettings(anthropic, { provider: "openai", apiKey: "k-12345678", model: "m" }, seal))
      .resolves.toMatchObject({ provider: "openai", sealedApiKey: "sealed:k-12345678", model: "m" });
  });

  it("needs a base URL for the custom OpenAI-compatible provider", async () => {
    const refused = await mergeDistillationSettings(anthropic, { provider: "openai-compatible" }, seal).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify((refused as BadRequestException).getResponse())).toContain("needs a baseUrl");
  });

  it("refuses a private address unless the operator allows them", async () => {
    vi.stubEnv("MEMOAR_DISTILLATION_ALLOW_PRIVATE_BASE_URLS", "");
    const refused = await mergeDistillationSettings(anthropic, { provider: "ollama" }, seal).catch((error: unknown) => error);
    expect(JSON.stringify((refused as BadRequestException).getResponse())).toMatch(/local or private address/u);

    vi.stubEnv("MEMOAR_DISTILLATION_ALLOW_PRIVATE_BASE_URLS", "true");
    await expect(mergeDistillationSettings(anthropic, { provider: "ollama" }, seal)).resolves.toMatchObject({ provider: "ollama" });
  });

  afterEach(() => { vi.unstubAllEnvs(); });
});

describe("which addresses the server will call", () => {
  it("recognises loopback, private, link-local and metadata addresses", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ["8.8.8.8", "2606:4700::1111"]) expect(isPrivateAddress(address), address).toBe(false);
  });

  it("resolves a name and refuses it when it points inward", async () => {
    await expect(assertBaseUrlAllowed("https://inward.example.test/v1", {}, () => Promise.resolve(["10.0.0.5"]))).rejects.toThrow(/private address/u);
    await expect(assertBaseUrlAllowed("https://public.example.test/v1", {}, () => Promise.resolve(["8.8.8.8"]))).resolves.toBeUndefined();
    await expect(assertBaseUrlAllowed("https://user:pass@public.example.test", {}, () => Promise.resolve(["8.8.8.8"]))).rejects.toThrow(/key field/u);
  });
});

describe("the operator's default provider", () => {
  it("reads any catalogued provider from the environment", () => {
    expect(distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "none" })).toBeInstanceOf(DisabledDistillationProvider);
    expect(distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "openai", OPENAI_API_KEY: "test-not-real", MEMOAR_DISTILLATION_MODEL: "m" }))
      .toBeInstanceOf(ModelDistillationProvider);
    expect(distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "gemini", MEMOAR_DISTILLATION_API_KEY: "test-not-real", MEMOAR_DISTILLATION_MODEL: "g" }))
      .toBeInstanceOf(ModelDistillationProvider);
    expect(distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "ollama", MEMOAR_DISTILLATION_MODEL: "llama" }).estimateCostCents(TEST_SESSION), "local is free")
      .toBe(0);
  });

  it("says which variable is missing", () => {
    expect(() => distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "mistral", MEMOAR_DISTILLATION_MODEL: "m" })).toThrow(/MISTRAL_API_KEY/u);
    expect(() => distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "groq", GROQ_API_KEY: "test-not-real" })).toThrow(/MEMOAR_DISTILLATION_MODEL/u);
    expect(() => distillationProviderFromEnv({ MEMOAR_DISTILLATION_PROVIDER: "openai-compatible", MEMOAR_DISTILLATION_MODEL: "m" })).toThrow(/MEMOAR_DISTILLATION_BASE_URL/u);
  });
});

describe("checking a provider before saving it", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function stubFetch(response: Response) {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(response));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("lists a provider's models with the stored key when none is sent", async () => {
    vi.stubEnv("MEMOAR_CREDENTIAL_KEY", "6b1f3c7d9a2e4f508192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8");
    const store = new DevArchiveStore();
    await store.saveDistillationSettings(TEST_CONTEXT, { ...defaultDistillationSettings(), provider: "groq", sealedApiKey: sealCredential("stored-key-not-real") });
    const fetchMock = stubFetch(new Response(JSON.stringify({ data: [{ id: "model-a" }] }), { status: 200 }));
    const service = new DistillationConnectionService(store);

    const listed = await service.listModels(TEST_CONTEXT, { provider: "groq" });

    expect(listed.models).toEqual([{ id: "model-a" }]);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.groq.com/openai/v1/models");
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("authorization")).toBe("Bearer stored-key-not-real");
    vi.unstubAllEnvs();
  });

  it("does not send the stored key to a different provider", async () => {
    vi.stubEnv("MEMOAR_CREDENTIAL_KEY", "6b1f3c7d9a2e4f508192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8");
    const store = new DevArchiveStore();
    await store.saveDistillationSettings(TEST_CONTEXT, { ...defaultDistillationSettings(), provider: "groq", sealedApiKey: sealCredential("stored-key-not-real") });
    const service = new DistillationConnectionService(store);

    await expect(service.listModels(TEST_CONTEXT, { provider: "openai" })).rejects.toThrow(BadRequestException);
    vi.unstubAllEnvs();
  });

  it("asks for a key before calling a hosted provider", async () => {
    const service = new DistillationConnectionService(new DevArchiveStore());
    await expect(service.listModels(TEST_CONTEXT, { provider: "openai" })).rejects.toThrow(BadRequestException);
    expect(await service.test(TEST_CONTEXT, { provider: "openai" })).toEqual({ ok: false, message: "Enter an API key for OpenAI first." });
  });

  it("reports success with the model that answered", async () => {
    stubFetch(new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }], usage: {} }), { status: 200 }));
    const service = new DistillationConnectionService(new DevArchiveStore());

    expect(await service.test(TEST_CONTEXT, { provider: "deepseek", apiKey: "test-key-not-real", model: "chat-model" }))
      .toEqual({ ok: true, message: "Connected to DeepSeek. chat-model answered.", model: "chat-model" });
  });

  it("reports the provider's own error in plain words", async () => {
    stubFetch(new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 }));
    const service = new DistillationConnectionService(new DevArchiveStore());

    const result = await service.test(TEST_CONTEXT, { provider: "mistral", apiKey: "test-key-not-real", model: "m" });
    expect(result).toEqual({ ok: false, message: "The provider did not accept the API key. The provider said: Invalid API key" });
  });
});
