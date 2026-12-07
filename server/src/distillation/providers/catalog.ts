// The providers an account can distill with, and what each one needs.
//
// Three wire shapes cover all of them: Anthropic's Messages API, Google's
// Gemini API, and the OpenAI chat completions shape that most other services
// and both local runners speak. A preset is a name and a default base URL. It
// never carries a model id, because the model list is fetched from the
// provider itself.

export type DistillationApiShape = "anthropic" | "gemini" | "openai-compatible";

export const DISTILLATION_PROVIDERS = [
  "none",
  "anthropic",
  "openai",
  "mistral",
  "groq",
  "openrouter",
  "deepseek",
  "together",
  "gemini",
  "ollama",
  "lmstudio",
  "openai-compatible",
] as const;

export type DistillationProviderName = (typeof DISTILLATION_PROVIDERS)[number];
export type ConfiguredProviderName = Exclude<DistillationProviderName, "none">;

export interface ProviderPreset {
  label: string;
  shape: DistillationApiShape;
  /** Null only for the custom OpenAI-compatible entry, which needs one given. */
  defaultBaseUrl: string | null;
  keyRequired: boolean;
  /** The environment variable the operator default reads the key from. */
  keyEnv: string | null;
  /** Runs on hardware the account already pays for, so it costs no budget. */
  local: boolean;
}

export const PROVIDER_PRESETS: Record<ConfiguredProviderName, ProviderPreset> = {
  anthropic: { label: "Anthropic", shape: "anthropic", defaultBaseUrl: "https://api.anthropic.com", keyRequired: true, keyEnv: "ANTHROPIC_API_KEY", local: false },
  openai: { label: "OpenAI", shape: "openai-compatible", defaultBaseUrl: "https://api.openai.com/v1", keyRequired: true, keyEnv: "OPENAI_API_KEY", local: false },
  mistral: { label: "Mistral", shape: "openai-compatible", defaultBaseUrl: "https://api.mistral.ai/v1", keyRequired: true, keyEnv: "MISTRAL_API_KEY", local: false },
  groq: { label: "Groq", shape: "openai-compatible", defaultBaseUrl: "https://api.groq.com/openai/v1", keyRequired: true, keyEnv: "GROQ_API_KEY", local: false },
  openrouter: { label: "OpenRouter", shape: "openai-compatible", defaultBaseUrl: "https://openrouter.ai/api/v1", keyRequired: true, keyEnv: "OPENROUTER_API_KEY", local: false },
  deepseek: { label: "DeepSeek", shape: "openai-compatible", defaultBaseUrl: "https://api.deepseek.com/v1", keyRequired: true, keyEnv: "DEEPSEEK_API_KEY", local: false },
  together: { label: "Together", shape: "openai-compatible", defaultBaseUrl: "https://api.together.xyz/v1", keyRequired: true, keyEnv: "TOGETHER_API_KEY", local: false },
  gemini: { label: "Google Gemini", shape: "gemini", defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta", keyRequired: true, keyEnv: "GEMINI_API_KEY", local: false },
  ollama: { label: "Ollama", shape: "openai-compatible", defaultBaseUrl: "http://localhost:11434/v1", keyRequired: false, keyEnv: null, local: true },
  lmstudio: { label: "LM Studio", shape: "openai-compatible", defaultBaseUrl: "http://localhost:1234/v1", keyRequired: false, keyEnv: null, local: true },
  "openai-compatible": { label: "OpenAI-compatible", shape: "openai-compatible", defaultBaseUrl: null, keyRequired: false, keyEnv: null, local: false },
};

export function isProviderName(value: string): value is DistillationProviderName {
  return (DISTILLATION_PROVIDERS as readonly string[]).includes(value);
}

/** The base URL a request goes to: the account's own, or the preset's. */
export function effectiveBaseUrl(provider: ConfiguredProviderName, baseUrl: string | null | undefined): string | null {
  const chosen = baseUrl?.trim() ? baseUrl.trim() : PROVIDER_PRESETS[provider].defaultBaseUrl;
  return chosen ? chosen.replace(/\/+$/u, "") : null;
}

/** Whether a base URL is the preset's own, which the operator vouches for. */
export function isPresetBaseUrl(provider: ConfiguredProviderName, baseUrl: string): boolean {
  const preset = PROVIDER_PRESETS[provider].defaultBaseUrl;
  return preset !== null && !PROVIDER_PRESETS[provider].local && preset.replace(/\/+$/u, "") === baseUrl.replace(/\/+$/u, "");
}
