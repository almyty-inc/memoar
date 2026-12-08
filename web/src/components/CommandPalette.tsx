import { Search } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { shortcutLabel } from '../lib/platform';
import { HighlightText, cn } from './ui';
import { arrange, rank, type Command, type LiveSource } from './command-search';
import { useLiveResults } from './use-live-results';

export type { Command, LiveSource } from './command-search';

/** The box's input, which Cmd-K and / focus from anywhere. */
export const SEARCH_BOX_ID = 'search-or-jump';

/** Puts focus in the search box, if it is on the page. */
export function focusSearchBox(): boolean {
  const input = document.getElementById(SEARCH_BOX_ID);
  if (!(input instanceof HTMLInputElement)) return false;
  input.focus();
  input.select();
  return true;
}

/**
 * The one search in the app: the box at the top of the sidebar.
 *
 * Typing lists results as they come, grouped: the full Search page for the
 * query, sessions found by their text, projects, memory, then places and
 * actions. Enter on a query opens the Search page with it, the arrow keys
 * reach every other result, and Escape closes the list and puts focus back
 * where it was. The list is a listbox the input controls, so a screen reader
 * hears the active option without focus leaving the field.
 */
export function CommandPalette({ commands, sources = [] }: {
  commands: Command[];
  /** Results that need a request: sessions by their text, memory. */
  sources?: readonly LiveSource[];
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const listId = useId();
  const live = useLiveResults(sources, open ? query : '');
  const results = useMemo(() => arrange(rank(commands, query), live.results), [commands, query, live.results]);

  // The list sits on top of the page, under the box, outside the scrolling sidebar.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const rect = inputRef.current?.closest('.search-box')?.getBoundingClientRect();
      if (rect) setAnchor({ top: rect.bottom + 6, left: rect.left });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-option="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery('');
    setActive(0);
    const target = returnTo.current;
    returnTo.current = null;
    if (refocus && target?.isConnected) target.focus();
    else inputRef.current?.blur();
  };

  const runAt = (index: number) => {
    const command = results[index];
    if (!command) return;
    const typed = query.trim();
    close(false);
    command.run(typed);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (!open) setOpen(true);
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) { event.preventDefault(); setActive((index) => Math.min(results.length - 1, index + 1)); }
    if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
    if (event.key === 'Enter') { event.preventDefault(); runAt(active); }
  };

  const style = anchor ? ({ '--search-top': `${anchor.top}px`, '--search-left': `${anchor.left}px` } as CSSProperties) : undefined;
  const typed = query.trim();

  return (
    <div className={cn('search-box', open && 'search-box-open')}>
      <Search size={14} aria-hidden="true" />
      <input
        ref={inputRef}
        id={SEARCH_BOX_ID}
        value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0); setOpen(true); }}
        onFocus={(event) => {
          if (!returnTo.current && event.relatedTarget instanceof HTMLElement) returnTo.current = event.relatedTarget;
          setOpen(true);
        }}
        onBlur={() => { setOpen(false); returnTo.current = null; }}
        onKeyDown={onKeyDown}
        placeholder="Search or jump to"
        aria-label="Search or jump to"
        aria-keyshortcuts="Meta+K Control+K /"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
      />
      {open ? null : <kbd aria-hidden="true">{shortcutLabel('K')}</kbd>}
      {/* On the body, because the sidebar's blur makes it the frame of any
          fixed box inside it and would clip the list to its width. */}
      {createPortal(<div className="search-pop" style={style} hidden={!open} onMouseDown={(event) => event.preventDefault()}>
        <div className="palette-list" id={listId} role="listbox" ref={listRef} aria-label="Results" aria-busy={live.pending}>
          {results.length === 0 ? <p className="palette-empty">{live.pending ? 'Searching…' : 'Nothing matches.'}</p> : null}
          {results.map((command, index) => {
            const heading = index === 0 || results[index - 1]?.group !== command.group ? command.group : null;
            return (
              <div key={command.id} role="presentation">
                {heading ? <div className="palette-group" role="presentation">{heading}</div> : null}
                <div
                  id={`${listId}-${index}`}
                  data-option={index}
                  role="option"
                  aria-selected={index === active}
                  className={cn('palette-option', index === active && 'active')}
                  onMouseMove={() => setActive(index)}
                  onClick={() => runAt(index)}
                >
                  <span className="palette-label"><HighlightText text={command.label(typed)} query={command.matchLabel ? query : ''} /></span>
                  {command.detail ? <span className="palette-detail">{command.detail}</span> : null}
                  {command.hint ? <kbd className="palette-hint">{command.hint}</kbd> : null}
                </div>
              </div>
            );
          })}
        </div>
        <footer className="palette-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>Enter</kbd> {typed && active === 0 && results[0]?.group === 'Search' ? 'search all sessions' : 'open'}</span>
          <span><kbd>Esc</kbd> close</span>
          {live.pending ? <span className="search-pending">Searching sessions…</span> : null}
        </footer>
      </div>, document.body)}
    </div>
  );
}
