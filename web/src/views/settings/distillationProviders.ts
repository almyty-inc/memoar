import type { DistillationProviderName } from '../../lib/api';

export type ConfiguredProvider = Exclude<DistillationProviderName, 'none'>;

export interface ProviderPreset {
  id: ConfiguredProvider;
  label: string;
  /** Shown as the base URL placeholder. Null when the account must give one. */
  defaultBaseUrl: string | null;
  keyRequired: boolean;
  keyPlaceholder: string;
}

/**
 * The providers on offer and the address each one starts with. No model ids:
 * those come from the provider's own list.
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'anthropic', label: 'Anthropic', defaultBaseUrl: 'https://api.anthropic.com', keyRequired: true, keyPlaceholder: 'sk-ant-…' },
  { id: 'openai', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', keyRequired: true, keyPlaceholder: 'sk-…' },
  { id: 'gemini', label: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', keyRequired: true, keyPlaceholder: 'AIza…' },
  { id: 'mistral', label: 'Mistral', defaultBaseUrl: 'https://api.mistral.ai/v1', keyRequired: true, keyPlaceholder: 'API key' },
  { id: 'groq', label: 'Groq', defaultBaseUrl: 'https://api.groq.com/openai/v1', keyRequired: true, keyPlaceholder: 'gsk_…' },
  { id: 'openrouter', label: 'OpenRouter', defaultBaseUrl: 'https://openrouter.ai/api/v1', keyRequired: true, keyPlaceholder: 'sk-or-…' },
  { id: 'deepseek', label: 'DeepSeek', defaultBaseUrl: 'https://api.deepseek.com/v1', keyRequired: true, keyPlaceholder: 'sk-…' },
  { id: 'together', label: 'Together', defaultBaseUrl: 'https://api.together.xyz/v1', keyRequired: true, keyPlaceholder: 'API key' },
  { id: 'ollama', label: 'Ollama (local)', defaultBaseUrl: 'http://localhost:11434/v1', keyRequired: false, keyPlaceholder: 'No key needed' },
  { id: 'lmstudio', label: 'LM Studio (local)', defaultBaseUrl: 'http://localhost:1234/v1', keyRequired: false, keyPlaceholder: 'No key needed' },
  { id: 'openai-compatible', label: 'Other OpenAI-compatible', defaultBaseUrl: null, keyRequired: false, keyPlaceholder: 'API key, if the server needs one' },
];

export function presetFor(provider: DistillationProviderName): ProviderPreset | null {
  return PROVIDER_PRESETS.find((preset) => preset.id === provider) ?? null;
}
