import { useEffect, useState } from 'react';

/** Text selected inside `container`, and where to put the button for it. */
function currentSelection(container: string): { text: string; top: number; left: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
  if (!anchor?.closest(container)) return null;
  const range = selection.getRangeAt(0);
  const rect = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : anchor.getBoundingClientRect();
  return { text, top: Math.max(8, rect.top - 40), left: Math.max(8, rect.left) };
}

/**
 * A "Save selection to memory" button that appears over text selected in the
 * transcript. It reads the selection from the page, so the transcript itself
 * needs no change to support it.
 */
export function SelectionToMemory({ container, onSave }: {
  /** A selector for the element whose text counts, such as `.session-body`. */
  container: string;
  onSave: (text: string) => void;
}) {
  const [picked, setPicked] = useState<{ text: string; top: number; left: number } | null>(null);

  useEffect(() => {
    const update = () => setPicked(currentSelection(container));
    document.addEventListener('mouseup', update);
    document.addEventListener('keyup', update);
    return () => {
      document.removeEventListener('mouseup', update);
      document.removeEventListener('keyup', update);
    };
  }, [container]);

  if (!picked) return null;
  return (
    <button
      type="button"
      className="button button-primary button-sm selection-to-memory"
      style={{ top: picked.top, left: picked.left }}
      // Keeps the selection alive through the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => { onSave(picked.text); setPicked(null); }}
    >
      Save selection to memory
    </button>
  );
}
