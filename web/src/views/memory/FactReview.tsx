import { useEffect, useState } from 'react';
import { Button } from '../../components/ui';
import { memoarApi, MemoarApiError } from '../../lib/api';
import { MEMORY_FACT_KINDS, type MemoryFact, type MemoryFactKind } from '../../lib/types';
import { FACT_KIND_LABELS } from './fact-labels';

interface Draft {
  key: number;
  keep: boolean;
  kind: MemoryFactKind;
  topic: string;
  markdown: string;
  turnStart?: number;
  turnEnd?: number;
}

type Suggestions = 'checking' | 'ready' | 'off' | 'no-key';

const SUGGESTION_NOTES: Record<Exclude<Suggestions, 'ready' | 'checking'>, string> = {
  off: 'Suggestions are off. Turn on distillation and add a provider key in Settings to have facts suggested. You can write facts by hand below.',
  'no-key': 'No provider key is set, so memoar may not be able to suggest facts. Add one in Settings under Distillation, or write facts by hand below.',
};

function failure(cause: unknown): string {
  if (cause instanceof MemoarApiError && cause.code === 'distillation_provider_unconfigured') return 'No distillation provider is configured. Add a provider key in Settings, or write the facts by hand.';
  if (cause instanceof MemoarApiError && cause.code === 'distillation_not_opted_in') return SUGGESTION_NOTES.off;
  if (cause instanceof MemoarApiError && cause.code === 'distillation_cost_cap_exceeded') return 'This would go over the monthly distillation budget. Raise it in Settings, or write the facts by hand.';
  return cause instanceof Error ? cause.message : 'Facts could not be suggested';
}

let nextKey = 0;
function draft(fields: Partial<Draft> = {}): Draft {
  nextKey += 1;
  return { key: nextKey, keep: true, kind: 'fact', topic: '', markdown: '', ...fields };
}

/**
 * Facts from one session, reviewed before anything is saved: suggested by the
 * account's provider, written by hand, or both. Each can be edited or left
 * out, and only the kept ones are saved.
 */
export function FactReview({ sessionId, initialText, onSaved, onCancel }: {
  sessionId: string;
  initialText?: string | undefined;
  onSaved: (facts: MemoryFact[]) => void;
  onCancel: () => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() => [draft({ markdown: initialText?.trim() ?? '' })]);
  const [suggestions, setSuggestions] = useState<Suggestions>('checking');
  const [busy, setBusy] = useState<'suggest' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void memoarApi.getDistillationSettings()
      .then((settings) => { if (!cancelled) setSuggestions(!settings.enabled ? 'off' : settings.keySet ? 'ready' : 'no-key'); })
      .catch(() => { if (!cancelled) setSuggestions('no-key'); });
    return () => { cancelled = true; };
  }, []);

  const update = (key: number, change: Partial<Draft>) => setDrafts((current) => current.map((entry) => (entry.key === key ? { ...entry, ...change } : entry)));

  const suggest = async () => {
    setBusy('suggest');
    setError(null);
    try {
      const proposal = await memoarApi.proposeMemoryFacts(sessionId);
      const found = proposal.facts.map((fact) => draft({ kind: fact.kind, topic: fact.topic, markdown: fact.markdown, turnStart: fact.turnStart, turnEnd: fact.turnEnd }));
      setDrafts((current) => [...current.filter((entry) => entry.markdown.trim() !== ''), ...found]);
      if (found.length === 0) setError('The provider found nothing worth keeping in this session. You can still write a fact by hand.');
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setBusy(null);
    }
  };

  const kept = drafts.filter((entry) => entry.keep && entry.markdown.trim() !== '');
  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      const saved: MemoryFact[] = [];
      for (const entry of kept) {
        saved.push(await memoarApi.createMemoryFact({
          sessionId,
          markdown: entry.markdown.trim(),
          kind: entry.kind,
          ...(entry.topic.trim() ? { topic: entry.topic.trim() } : {}),
          ...(entry.turnStart !== undefined ? { turnStart: entry.turnStart } : {}),
          ...(entry.turnEnd !== undefined ? { turnEnd: entry.turnEnd } : {}),
        }));
      }
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The facts could not be saved');
      setBusy(null);
    }
  };

  return (
    <div className="fact-review">
      <div className="fact-review-suggest">
        <Button size="sm" disabled={busy !== null || suggestions === 'off' || suggestions === 'checking'} onClick={() => void suggest()}>
          {busy === 'suggest' ? 'Reading the session' : 'Suggest facts from this session'}
        </Button>
        {suggestions === 'off' || suggestions === 'no-key' ? <p className="meta">{SUGGESTION_NOTES[suggestions]}</p> : null}
        {suggestions === 'ready' ? <p className="meta">Uses your distillation provider and counts against the monthly budget.</p> : null}
      </div>

      {error ? <p role="alert" className="error-note">{error}</p> : null}

      <ol className="fact-drafts">
        {drafts.map((entry, index) => (
          <li key={entry.key} className="fact-draft">
            <div className="fact-draft-head">
              <label className="fact-keep"><input type="checkbox" checked={entry.keep} onChange={(event) => update(entry.key, { keep: event.target.checked })} /> Keep</label>
              <select aria-label={`Kind of fact ${index + 1}`} value={entry.kind} onChange={(event) => update(entry.key, { kind: event.target.value as MemoryFactKind })}>
                {MEMORY_FACT_KINDS.map((kind) => <option key={kind} value={kind}>{FACT_KIND_LABELS[kind]}</option>)}
              </select>
              <input aria-label={`Topic of fact ${index + 1}`} placeholder="Topic (optional)" value={entry.topic} onChange={(event) => update(entry.key, { topic: event.target.value })} />
              {entry.turnStart !== undefined ? <span className="meta">Turns {entry.turnStart} to {entry.turnEnd}</span> : null}
              <Button size="sm" variant="ghost" onClick={() => setDrafts((current) => current.filter((item) => item.key !== entry.key))}>Remove</Button>
            </div>
            <textarea aria-label={`Fact ${index + 1}`} rows={3} placeholder="What should agents know? One fact, decision or convention." value={entry.markdown} onChange={(event) => update(entry.key, { markdown: event.target.value })} />
          </li>
        ))}
      </ol>
      <div><Button size="sm" variant="ghost" onClick={() => setDrafts((current) => [...current, draft()])}>Add a fact by hand</Button></div>

      <div className="modal-actions">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={busy !== null || kept.length === 0} onClick={() => void save()}>
          {busy === 'save' ? 'Saving' : kept.length > 1 ? `Save ${kept.length} facts to memory` : 'Save to memory'}
        </Button>
      </div>
    </div>
  );
}
