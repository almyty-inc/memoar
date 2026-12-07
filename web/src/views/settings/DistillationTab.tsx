import { memoarApi, type DistillationSettings } from '../../lib/api';
import { Badge, Toggle } from '../../components/ui';
import { DistillationProviderForm } from './DistillationProviderForm';
import { presetFor } from './distillationProviders';

/** Cents, as an amount a person recognises. */
function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function DistillationTab({ distillation, setDistillation, distillationError, distillationSaving, persistDistillation, apiKeyDraft, setApiKeyDraft }: {
  distillation: DistillationSettings | null;
  setDistillation: (value: DistillationSettings | null) => void;
  distillationError: string | null;
  distillationSaving: boolean;
  persistDistillation: (update: Parameters<typeof memoarApi.updateDistillationSettings>[0]) => Promise<void>;
  apiKeyDraft: string;
  setApiKeyDraft: (value: string) => void;
}) {
  // Local runners need no key, so a chosen provider is enough for them.
  const configured = Boolean(distillation && distillation.provider !== 'none' && (distillation.keySet || !presetFor(distillation.provider)?.keyRequired));
  const active = Boolean(distillation?.enabled) && configured;
  return (
    <section className="settings-section">
      <header>
        <div>
          <h2>Distillation</h2>
          <p>Reads sessions with a language model and keeps the decisions as notes. It runs on your own provider key or on a model on your own machine.</p>
        </div>
        <Badge className={active ? 'status-active' : undefined}>
          <span className={active ? 'dot dot-ok' : 'dot'} aria-hidden="true" /> {active ? 'Active' : 'Off'}
        </Badge>
      </header>

      {/*
        The one feature that sends archived content anywhere else, so it
        says so plainly rather than burying it in a tooltip.
      */}
      <p className="settings-note">
        This is the only part of Memoar that sends your sessions to a third party. Nothing is sent until you
        choose a provider and save it. A key is stored encrypted and never shown again. A local model such as
        Ollama or LM Studio keeps your sessions on your own machine.
      </p>

      {distillationError ? <p role="alert" className="error-note">{distillationError}</p> : null}

      <DistillationProviderForm
        // A new key whenever the saved settings change, so the draft restarts
        // from what is stored rather than from what was typed before.
        key={distillation ? `${distillation.provider}|${distillation.baseUrl ?? ''}|${distillation.model ?? ''}|${distillation.keyHint ?? ''}` : 'loading'}
        distillation={distillation}
        saving={distillationSaving}
        persist={persistDistillation}
        apiKeyDraft={apiKeyDraft}
        setApiKeyDraft={setApiKeyDraft}
      />

      <div className="form-grid">
        <Toggle
          checked={distillation?.enabled ?? false}
          onChange={(value) => void persistDistillation({ enabled: value })}
          label="Distil sessions"
          hint={configured ? 'Runs only when you ask for a session to be distilled' : 'Choose a provider first'}
        />
        <label className="field-label">Monthly limit
          <input
            type="number"
            min={0}
            step={1}
            value={distillation ? distillation.monthlyBudgetCents / 100 : 0}
            disabled={!distillation || distillationSaving}
            onChange={(event) => setDistillation(distillation ? { ...distillation, monthlyBudgetCents: Math.max(0, Math.round(Number(event.target.value) * 100)) } : null)}
            onBlur={(event) => void persistDistillation({ monthlyBudgetCents: Math.max(0, Math.round(Number(event.target.value) * 100)) })}
          />
        </label>
      </div>

      {distillation ? (
        <p className="settings-note">
          {money(distillation.monthlySpentCents)} of {money(distillation.monthlyBudgetCents)} used this month.
          A session is refused before it runs if its estimate would take you past the limit.
        </p>
      ) : null}
    </section>
  );
}
