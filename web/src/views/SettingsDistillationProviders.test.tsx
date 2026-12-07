import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from './Settings';
import { memoarApi, type DistillationSettings, type TenantSettings } from '../lib/api';

const SETTINGS: TenantSettings = {
  redaction: { secretScan: true, pathScan: false, emailScan: false, customPatterns: [] },
  retention: { policy: 'indefinite', exemptCollected: true },
  updatedAt: null,
};

function distillation(overrides: Partial<DistillationSettings> = {}): DistillationSettings {
  return {
    enabled: false, provider: 'none', model: null, baseUrl: null, keySet: false, keyHint: null,
    monthlyBudgetCents: 0, monthlySpentCents: 0, remainingCents: 0, budgetWindowStartedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

async function openTab(settings: DistillationSettings) {
  vi.spyOn(memoarApi, 'getDistillationSettings').mockResolvedValue(settings);
  render(
    <SettingsView
      apiKeys={[]}
      mcpEndpoint="http://localhost:4000/mcp"
      user={{ id: 'u1', email: 'owner@memoar.local', displayName: 'Owner', hasPassword: true }}
      onCreateKey={() => Promise.resolve('secret')}
      onKeyRevoked={() => undefined}
    />,
  );
  await userEvent.click(await screen.findByRole('button', { name: /Distillation/u }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(memoarApi, 'getSettings').mockResolvedValue(SETTINGS);
});

describe('distillation providers beyond Anthropic', () => {
  it('offers the hosted and local providers', async () => {
    await openTab(distillation());
    const select = await screen.findByLabelText(/Provider/u);
    const labels = Array.from((select as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Anthropic', 'OpenAI', 'Google Gemini', 'Mistral', 'Groq', 'OpenRouter', 'DeepSeek', 'Together', 'Ollama (local)', 'LM Studio (local)', 'Other OpenAI-compatible']));
  });

  it('fetches the model list once a key is entered and saves a picked model', async () => {
    const list = vi.spyOn(memoarApi, 'listDistillationModels').mockResolvedValue([{ id: 'model-b' }, { id: 'model-a', label: 'Model A' }]);
    const update = vi.spyOn(memoarApi, 'updateDistillationSettings').mockResolvedValue(distillation({ provider: 'openai', keySet: true, keyHint: '5678' }));
    await openTab(distillation());

    await userEvent.selectOptions(await screen.findByLabelText(/Provider/u), 'openai');
    expect(update, 'choosing a provider is a draft, not a save').not.toHaveBeenCalled();
    expect(list, 'a hosted provider is not asked before it has a key').not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText(/^API key/u), 'test-key-5678');
    await userEvent.tab();

    await waitFor(() => { expect(list).toHaveBeenCalledWith({ provider: 'openai', baseUrl: null, apiKey: 'test-key-5678' }); });
    expect(await screen.findByText(/2 models available/u)).toBeInTheDocument();
    const options = Array.from(document.querySelectorAll('#distillation-model-options option')).map((option) => (option as HTMLOptionElement).value);
    expect(options).toEqual(['model-b', 'model-a']);

    await userEvent.type(screen.getByLabelText(/^Model/u), 'model-a');
    await userEvent.click(screen.getByRole('button', { name: 'Save provider' }));

    await waitFor(() => {
      expect(update).toHaveBeenCalledWith({ provider: 'openai', baseUrl: null, model: 'model-a', apiKey: 'test-key-5678' });
    });
  });

  it('accepts a model id the provider did not list', async () => {
    vi.spyOn(memoarApi, 'listDistillationModels').mockResolvedValue([{ id: 'listed' }]);
    const update = vi.spyOn(memoarApi, 'updateDistillationSettings').mockResolvedValue(distillation({ provider: 'groq', keySet: true }));
    await openTab(distillation({ provider: 'groq', keySet: true, keyHint: 'abcd' }));

    await userEvent.type(await screen.findByLabelText(/^Model/u), 'my-fine-tune');
    await userEvent.click(screen.getByRole('button', { name: 'Save provider' }));

    // The stored key is left alone: no apiKey is sent at all.
    await waitFor(() => { expect(update).toHaveBeenCalledWith({ provider: 'groq', baseUrl: null, model: 'my-fine-tune' }); });
  });

  it('asks a local runner for its models with no key, at its preset address', async () => {
    const list = vi.spyOn(memoarApi, 'listDistillationModels').mockResolvedValue([{ id: 'llama3' }]);
    await openTab(distillation());

    await userEvent.selectOptions(await screen.findByLabelText(/Provider/u), 'ollama');

    await waitFor(() => { expect(list).toHaveBeenCalledWith({ provider: 'ollama', baseUrl: null }); });
    expect(screen.getByLabelText(/Base URL/u)).toHaveAttribute('placeholder', 'http://localhost:11434/v1');
    expect(screen.getByLabelText(/API key \(optional\)/u)).toBeInTheDocument();
  });

  it('needs a base URL for another OpenAI-compatible server', async () => {
    await openTab(distillation());
    await userEvent.selectOptions(await screen.findByLabelText(/Provider/u), 'openai-compatible');

    expect(screen.getByRole('button', { name: 'Save provider' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Base URL/u), 'https://llm.example.test/v1');
    expect(screen.getByRole('button', { name: 'Save provider' })).toBeEnabled();
  });

  it('says why the model list could not be fetched', async () => {
    vi.spyOn(memoarApi, 'listDistillationModels').mockRejectedValue(new Error('The provider did not accept the API key.'));
    await openTab(distillation({ provider: 'mistral', keySet: true, keyHint: 'abcd' }));

    await userEvent.click(await screen.findByRole('button', { name: 'Refresh models' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The provider did not accept the API key.');
  });

  it('tests the connection and reports success or the provider error', async () => {
    const test = vi.spyOn(memoarApi, 'testDistillationConnection')
      .mockResolvedValueOnce({ ok: true, message: 'Connected to Google Gemini. gemini-x answered.', model: 'gemini-x' })
      .mockResolvedValueOnce({ ok: false, message: 'The provider has no such model or endpoint.' });
    await openTab(distillation({ provider: 'gemini', keySet: true, keyHint: 'abcd', model: 'gemini-x' }));

    await userEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Connected to Google Gemini. gemini-x answered.');
    expect(test).toHaveBeenCalledWith({ provider: 'gemini', baseUrl: null, model: 'gemini-x' });

    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The provider has no such model or endpoint.');
  });
});
