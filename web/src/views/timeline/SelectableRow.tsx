import type { ReactNode } from 'react';
import { cn } from '../../components/ui';

/**
 * A session row that can be ticked.
 *
 * The checkbox sits over the agent mark and shows on hover, on focus, and
 * whenever anything is selected. Shift-click on the row ticks it too, and
 * ticks every row back to the last one ticked. A plain click still opens the
 * session, and Cmd- or Ctrl-click still opens it in a new tab.
 */
export function SelectableRow({ id, title, checked, selecting, onToggle, children }: {
  id: string;
  title: string;
  checked: boolean;
  /** Something in the list is selected, so every checkbox shows. */
  selecting: boolean;
  onToggle: (id: string, range: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div
      className={cn('selectable-row', checked && 'is-selected', selecting && 'is-selecting')}
      onClickCapture={(event) => {
        if (!event.shiftKey || (event.target as HTMLElement).closest('.row-check')) return;
        event.preventDefault();
        event.stopPropagation();
        onToggle(id, true);
      }}
    >
      <label className="row-check">
        <input
          type="checkbox"
          checked={checked}
          aria-label={`Select ${title}`}
          onChange={() => undefined}
          onClick={(event) => { event.stopPropagation(); onToggle(id, event.shiftKey); }}
        />
      </label>
      {children}
    </div>
  );
}
