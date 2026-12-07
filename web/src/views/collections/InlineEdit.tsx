import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../../components/ui';

/**
 * Text that turns into a field where it stands.
 *
 * Enter saves a one-line field, Cmd- or Ctrl-Enter saves a description,
 * Escape puts the old text back. The parent decides when editing starts, so
 * a menu item and a click on the text both open the same field.
 */
export function InlineEdit({ value, label, editing, multiline = false, required = false, onEdit, onDone, onSave, children }: {
  value: string;
  /** The field's accessible name. */
  label: string;
  editing: boolean;
  multiline?: boolean;
  required?: boolean;
  onEdit: () => void;
  onDone: () => void;
  onSave: (value: string) => Promise<void>;
  /** What shows when not editing. Clicking it starts editing. */
  children: ReactNode;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!editing) {
    const start = () => { setDraft(value); setError(null); onEdit(); };
    // A span rather than a button: inside a heading, a button is sized as a
    // control and wrapped the title at a fraction of the line.
    return (
      <span
        role="button"
        tabIndex={0}
        className="inline-edit-view"
        aria-label={`Edit ${label.toLocaleLowerCase()}`}
        onClick={start}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); start(); } }}
      >
        {children}
      </span>
    );
  }

  const save = async () => {
    const next = draft.trim();
    if (required && !next) { setError(`${label} cannot be empty.`); return; }
    if (next === value.trim()) { onDone(); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave(next);
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Not saved');
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); onDone(); return; }
    if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); }
  };

  const field = multiline
    ? <textarea aria-label={label} value={draft} rows={3} autoFocus onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />
    : <input aria-label={label} value={draft} autoFocus onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />;

  return (
    <div className="inline-edit">
      {field}
      <div className="inline-edit-actions">
        <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving' : 'Save'}</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      {error ? <p role="alert" className="error-note">{error}</p> : null}
    </div>
  );
}
