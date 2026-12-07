// An account's distillation settings: what an update does to them, and the
// provider they resolve to.

import { BadRequestException } from "@nestjs/common";
import type { DistillationSettings } from "../archive-store.js";
import { openCredential } from "../credentials.js";
import { DisabledDistillationProvider } from "../distillation.providers.js";
import type { DistillationProvider } from "../distillation.types.js";
import type { UpdateDistillationSettingsDto } from "../settings.dto.js";
import { effectiveBaseUrl, isPresetBaseUrl, PROVIDER_PRESETS, type ConfiguredProviderName } from "./providers/catalog.js";
import { createDistillationProvider } from "./providers/factory.js";
import { assertBaseUrlAllowed, BaseUrlRefusedError } from "./providers/url-guard.js";

/** The model Anthropic distillation used before a model could be chosen. */
const LEGACY_ANTHROPIC_MODEL = "claude-opus-5";

function invalid(detail: string): BadRequestException {
  return new BadRequestException({
    type: "https://memoar.dev/problems/invalid-settings",
    title: "Invalid settings",
    status: 400,
    code: "invalid_settings",
    detail,
  });
}

/** Refuses an address the server must not call, as a 400 the settings page can show. */
export async function checkBaseUrl(provider: ConfiguredProviderName, baseUrl: string | null, env: Record<string, string | undefined> = process.env): Promise<void> {
  const target = effectiveBaseUrl(provider, baseUrl);
  if (!target || isPresetBaseUrl(provider, target)) return;
  try {
    await assertBaseUrlAllowed(target, env);
  } catch (error) {
    if (error instanceof BaseUrlRefusedError) throw invalid(error.message);
    throw error;
  }
}

/**
 * The settings after an update.
 *
 * Changing the provider without sending a key clears the stored key, and
 * without sending a model or base URL resets those too. One provider's key
 * must not be sent to another provider's address, and model ids differ
 * between providers.
 */
export async function mergeDistillationSettings(
  current: DistillationSettings,
  body: UpdateDistillationSettingsDto,
  seal: (apiKey: string) => string,
): Promise<DistillationSettings> {
  if (body.monthlyBudgetCents !== undefined && (!Number.isInteger(body.monthlyBudgetCents) || body.monthlyBudgetCents < 0)) {
    throw invalid("monthlyBudgetCents must be a non-negative integer");
  }
  const switching = body.provider !== undefined && body.provider !== current.provider;
  const next: DistillationSettings = {
    ...current,
    ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
    ...(body.provider !== undefined ? { provider: body.provider } : {}),
    ...(body.model !== undefined ? { model: body.model || null } : switching ? { model: null } : {}),
    ...(body.baseUrl !== undefined ? { baseUrl: body.baseUrl || null } : switching ? { baseUrl: null } : {}),
    ...(body.monthlyBudgetCents !== undefined ? { monthlyBudgetCents: body.monthlyBudgetCents } : {}),
    // Three states, not two. Absent leaves the stored credential alone, null
    // clears it, and a string replaces it.
    ...(body.apiKey === undefined ? (switching ? { sealedApiKey: null } : {}) : { sealedApiKey: body.apiKey === null ? null : seal(body.apiKey) }),
  };
  if (next.provider === "none") return next;
  const preset = PROVIDER_PRESETS[next.provider];
  // A provider with no credential cannot distill, and saying so when it is
  // chosen is far better than a job that fails much later for no stated reason.
  if (preset.keyRequired && next.sealedApiKey === null) {
    throw invalid(`${next.provider} needs an apiKey: send one with the provider, or set provider to "none"`);
  }
  if (!effectiveBaseUrl(next.provider, next.baseUrl)) {
    throw invalid(`${next.provider} needs a baseUrl: the address of the OpenAI-compatible server`);
  }
  await checkBaseUrl(next.provider, next.baseUrl);
  return next;
}

/**
 * The provider this account distills with.
 *
 * Null when the account has set up none of its own, which is the only case
 * where the operator's shared provider may be considered. An account that has
 * set one up but cannot use it gets the disabled provider instead: a key that
 * will not open after MEMOAR_CREDENTIAL_KEY is rotated, or an address that now
 * resolves somewhere private. Better to say distillation is unavailable than to
 * fall back to somebody else's credential.
 */
export async function tenantDistillationProvider(settings: DistillationSettings): Promise<DistillationProvider | null> {
  if (settings.provider === "none") return null;
  const preset = PROVIDER_PRESETS[settings.provider];
  if (preset.keyRequired && !settings.sealedApiKey) return null;
  const apiKey = settings.sealedApiKey ? openCredential(settings.sealedApiKey) : null;
  if (settings.sealedApiKey && !apiKey) return new DisabledDistillationProvider();
  try {
    // Checked again at run time: a name that resolved to a public address
    // when it was saved may not any more.
    await checkBaseUrl(settings.provider, settings.baseUrl);
    const model = settings.model ?? (settings.provider === "anthropic" ? LEGACY_ANTHROPIC_MODEL : null);
    return createDistillationProvider({ provider: settings.provider, baseUrl: settings.baseUrl, apiKey, model });
  } catch {
    return new DisabledDistillationProvider();
  }
}
