// Which provider one account distills with.
// Shared by distillation runs and fact proposals so both resolve it the same way.

import type { DistillationSettings } from "./archive-store.js";
import { DisabledDistillationProvider } from "./distillation.providers.js";
import type { DistillationProvider } from "./distillation.types.js";
import { tenantDistillationProvider } from "./distillation/tenant-settings.js";

/**
 * The provider this tenant distills with.
 *
 * Resolved per request from the account's own settings rather than injected
 * once for the whole process: any provider the account configured (Anthropic,
 * OpenAI, Gemini, or an OpenAI-compatible server). The injected provider is
 * the operator's shared key, which is only reachable when the account has set
 * up none of its own and the operator has explicitly said it may be spent on
 * everybody's behalf.
 *
 * An account whose own provider cannot be used (a key that will not open
 * after MEMOAR_CREDENTIAL_KEY was rotated, an address that now resolves
 * somewhere private) gets the disabled provider rather than somebody else's
 * credential.
 */
export async function providerForSettings(settings: DistillationSettings, shared: DistillationProvider): Promise<DistillationProvider> {
  const own = await tenantDistillationProvider(settings);
  if (own) return own;
  if (process.env.MEMOAR_ALLOW_SHARED_DISTILLATION_KEY === "true") return shared;
  return new DisabledDistillationProvider();
}

/** Whether a resolved provider can distill at all, so a caller can answer 409 before spending budget. */
export function isProviderConfigured(provider: DistillationProvider): boolean {
  return !(provider instanceof DisabledDistillationProvider);
}
