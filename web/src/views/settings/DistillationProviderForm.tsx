import { useState } from 'react';
import { memoarApi, type DistillationConnection, type DistillationModel, type DistillationSettings, type DistillationTestResult } from '../../lib/api';
import { Button } from '../../components/ui';
import { PROVIDER_PRESETS, presetFor, type ConfiguredProvider } from './distillationProviders';

type Persist = (update: Parameters<typeof memoarApi.updateDistillationSettings>[0]) => Promise<void>;

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Which provider, where, with which key and which model.
 *
 * A draft until saved: choosing a provider here sends nothing, because a
 * provider without its key would be refused, and one provider's stored key
 * must not be tried against another. The parent remounts this with a new key
 * whenever the saved settings change, so the draft always starts from them.
 */
export function DistillationProviderForm({ distillation, saving, persist, apiKeyDraft, setApiKeyDraft }: {
  distillation: DistillationSettings | null;
  saving: boolean;
  persist: Persist;
  apiKeyDraft: string;
  setApiKeyDraft: (value: string) => void;
}) {
  const stored = distillation?.provider ?? 'none';
  const [provider, setProvider] = useState(stored);
  const [baseUrl, setBaseUrl] = useState(distillation?.baseUrl ?? '');
  const [model, setModel] = useState(distillation?.model ?? '');
  const [models, setModels] = useState<DistillationModel[] | null>(null);
  const [modelsNote, setModelsNote] = useState<{ error: boolean; text: string } | null>(null);
  const [test, setTest] = useState<DistillationTestResult | null>(null);
  const [testing, setTesting] = useState(false);

  const preset = presetFor(provider);
  const storedKeyApplies = provider === stored && Boolean(distillation?.keySet);
  const hasKey = apiKeyDraft.length > 0 || storedKeyApplies;
  const ready = preset !== null && (!preset.keyRequired || hasKey) && (preset.defaultBaseUrl !== null || baseUrl.trim().length > 0);
  const disabled = !distillation || saving;

  const connection = (id: ConfiguredProvider, address = baseUrl): DistillationConnection => ({
    provider: id,
    baseUrl: address.trim() || null,
    ...(apiKeyDraft ? { apiKey: apiKeyDraft } : {}),
  });

  const loadModels = (id: ConfiguredProvider, address = baseUrl) => {
    setModelsNote({ error: false, text: 'Asking the provider for its models…' });
    memoarApi.listDistillationModels(connection(id, address))
      .then((found) => {
        setModels(found);
        setModelsNote({ error: false, text: found.length ? `${found.length} models available. Pick one or type an id.` : 'The provider listed no models. Type an id.' });
      })
      .catch((error: unknown) => {
        setModels(null);
        setModelsNote({ error: true, text: message(error, 'The provider could not be asked for its models') });
      });
  };

  /** Asks for models only once there is enough to ask with. */
  const maybeLoadModels = (id = provider, address = baseUrl) => {
    const target = presetFor(id);
    if (!target) return;
    if (target.keyRequired && !(apiKeyDraft.length > 0 || (id === stored && distillation?.keySet))) return;
    if (!target.defaultBaseUrl && !address.trim()) return;
    loadModels(target.id, address);
  };

  const chooseProvider = (next: DistillationSettings['provider']) => {
    // Choosing "none" clears the key at once: keeping somebody's credential
    // after they turned the feature off would be holding a secret with no
    // reason to.
    if (next === 'none') {
      void persist({ provider: 'none', apiKey: null });
      return;
    }
    setProvider(next);
    setBaseUrl(next === stored ? distillation?.baseUrl ?? '' : '');
    setModel(next === stored ? distillation?.model ?? '' : '');
    setModels(null);
    setModelsNote(null);
    setTest(null);
    maybeLoadModels(next, next === stored ? distillation?.baseUrl ?? '' : '');
  };

  const save = () => {
    if (!preset) return;
    void persist({
      provider: preset.id,
      baseUrl: baseUrl.trim() || null,
      model: model.trim() || null,
      ...(apiKeyDraft ? { apiKey: apiKeyDraft } : {}),
    });
  };

  const runTest = () => {
    if (!preset) return;
    setTesting(true);
    setTest(null);
    memoarApi.testDistillationConnection({ ...connection(preset.id), model: model.trim() || null })
      .then(setTest)
      .catch((error: unknown) => { setTest({ ok: false, message: message(error, 'The test could not be run') }); })
      .finally(() => { setTesting(false); });
  };

  return (
    <>
      <div className="form-grid">
        <label className="field-label">Provider
          <select value={provider} disabled={disabled} onChange={(event) => chooseProvider(event.target.value as DistillationSettings['provider'])}>
            <option value="none">None, distillation off</option>
            {PROVIDER_PRESETS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>

        {preset ? (
          <label className="field-label">Base URL
            <input
              type="url"
              placeholder={preset.defaultBaseUrl ?? 'https://your-server.example/v1'}
              value={baseUrl}
              disabled={disabled}
              onChange={(event) => setBaseUrl(event.target.value)}
              onBlur={() => maybeLoadModels()}
            />
          </label>
        ) : null}
      </div>

      {preset ? (
        <>
          <div className="form-grid">
            <label className="field-label">
              {storedKeyApplies ? `API key (one ending ${distillation?.keyHint ?? '••••'} is stored)` : preset.keyRequired ? 'API key' : 'API key (optional)'}
              <input
                type="password"
                autoComplete="off"
                placeholder={storedKeyApplies ? 'Enter a new key to replace it' : preset.keyPlaceholder}
                value={apiKeyDraft}
                disabled={disabled}
                onChange={(event) => setApiKeyDraft(event.target.value)}
                onBlur={() => maybeLoadModels()}
              />
            </label>

            <label className="field-label">Model
              <input
                type="text"
                list="distillation-model-options"
                placeholder="Pick from the list or type a model id"
                value={model}
                disabled={disabled}
                onChange={(event) => setModel(event.target.value)}
                onFocus={() => { if (models === null && modelsNote === null) maybeLoadModels(); }}
              />
              <datalist id="distillation-model-options">
                {(models ?? []).map((option) => <option key={option.id} value={option.id}>{option.label ?? option.id}</option>)}
              </datalist>
            </label>
          </div>

          {modelsNote ? <p className={modelsNote.error ? 'error-note' : 'field-hint'} role={modelsNote.error ? 'alert' : 'status'}>{modelsNote.text}</p> : null}

          <div className="actions">
            <Button variant="primary" size="sm" disabled={disabled || !ready} onClick={save}>Save provider</Button>
            <Button size="sm" disabled={disabled || !ready || testing} onClick={runTest}>{testing ? 'Testing…' : 'Test connection'}</Button>
            <Button size="sm" disabled={disabled || !ready} onClick={() => preset && loadModels(preset.id)}>Refresh models</Button>
            {distillation?.keySet ? (
              <Button size="sm" disabled={disabled} onClick={() => void persist({ provider: 'none', apiKey: null })}>Remove key</Button>
            ) : null}
          </div>

          {test ? <p className={test.ok ? 'ok-note' : 'error-note'} role={test.ok ? 'status' : 'alert'}>{test.message}</p> : null}
        </>
      ) : null}
    </>
  );
}
