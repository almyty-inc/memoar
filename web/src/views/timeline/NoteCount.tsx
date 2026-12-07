import { plural } from '../../components/ui';

/** How many notes and summaries a session has, on its row. Nothing for a session without any. */
export function NoteCount({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <span className="note-count" title={`${plural(count, 'note')} written about this session`}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12"><path d="M3 2h10v9l-3 3H3z M10 14v-3h3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      {plural(count, 'note')}
    </span>
  );
}
