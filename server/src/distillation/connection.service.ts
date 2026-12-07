// Asking a provider what it has, and whether it answers, before saving it.

import { BadGatewayException, BadRequestException, HttpException, Inject, Injectable } from "@nestjs/common";
import type { SettingsStore, TenantContext } from "../archive-store.js";
import { openCredential } from "../credentials.js";
import { ARCHIVE_STORE } from "../tokens.js";
import type { DistillationConnectionDto, DistillationTestDto } from "./connection.dto.js";
import { PROVIDER_PRESETS } from "./providers/catalog.js";
import { plainError } from "./providers/errors.js";
import { createChatClient } from "./providers/factory.js";
import type { ChatClient, ProviderModel } from "./providers/types.js";
import { checkBaseUrl } from "./tenant-settings.js";

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  model?: string;
}

/** Short timeouts: a person is waiting on the settings page. */
const INTERACTIVE_TIMEOUT_MS = 20_000;

function problemDetail(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === "object" && response !== null && typeof (response as { detail?: unknown }).detail === "string") {
      return (response as { detail: string }).detail;
    }
  }
  if (error instanceof Error && error.message === "distillation_model_refused") return "The model refused the request.";
  return plainError(error);
}

@Injectable()
export class DistillationConnectionService {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: SettingsStore) {}

  /** The key to use: the one sent, or the stored one when the provider is unchanged. */
  private async keyFor(context: TenantContext, body: DistillationConnectionDto): Promise<string | null> {
    if (body.apiKey !== undefined) return body.apiKey || null;
    const stored = await this.store.getDistillationSettings(context);
    if (stored.provider !== body.provider || !stored.sealedApiKey) return null;
    return openCredential(stored.sealedApiKey);
  }

  private async clientFor(context: TenantContext, body: DistillationConnectionDto): Promise<ChatClient> {
    const preset = PROVIDER_PRESETS[body.provider];
    const apiKey = await this.keyFor(context, body);
    const invalid = (detail: string) => new BadRequestException({
      type: "https://memoar.dev/problems/invalid-settings", title: "Invalid settings", status: 400, code: "invalid_settings", detail,
    });
    if (preset.keyRequired && !apiKey) throw invalid(`Enter an API key for ${preset.label} first.`);
    if (!preset.defaultBaseUrl && !body.baseUrl) throw invalid(`Enter the base URL of the ${preset.label} server first.`);
    await checkBaseUrl(body.provider, body.baseUrl ?? null);
    return createChatClient({ provider: body.provider, baseUrl: body.baseUrl ?? null, apiKey }, { timeoutMs: INTERACTIVE_TIMEOUT_MS });
  }

  async listModels(context: TenantContext, body: DistillationConnectionDto): Promise<{ models: ProviderModel[] }> {
    const client = await this.clientFor(context, body);
    try {
      return { models: await client.listModels() };
    } catch (error) {
      throw new BadGatewayException({
        type: "https://memoar.dev/problems/provider-request-failed",
        title: "The provider could not be asked for its models",
        status: 502,
        code: "provider_request_failed",
        detail: problemDetail(error),
      });
    }
  }

  /**
   * One tiny request. With a model it asks that model for a one-word answer,
   * which proves the key, the address and the model together. Without one it
   * lists the models, which proves the key and the address.
   */
  async test(context: TenantContext, body: DistillationTestDto): Promise<ConnectionTestResult> {
    const label = PROVIDER_PRESETS[body.provider].label;
    try {
      const client = await this.clientFor(context, body);
      if (body.model) {
        await client.createMessage({ model: body.model, maxTokens: 16, system: "Reply with the single word OK.", prompt: "ping" });
        return { ok: true, message: `Connected to ${label}. ${body.model} answered.`, model: body.model };
      }
      const models = await client.listModels();
      return { ok: true, message: `Connected to ${label}. ${models.length} models are available. Choose one and test again to try it.` };
    } catch (error) {
      return { ok: false, message: problemDetail(error) };
    }
  }
}
