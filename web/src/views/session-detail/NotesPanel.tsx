import { useState } from 'react';
import { Markdown } from '../../components/Markdown';
import { Button, formatDate, plural } from '../../components/ui';
import { authorLabel, inlineNoteAnchor, noteKindLabel, panelNoteAnchor, turnAnchor, type SessionNote } from '../../lib/notes';
import { spanLabel, type TurnSpan } from '../../lib/turn-span';
import { reveal } from './reveal';

/**
 * Every note and summary on the session, above the transcript: what it says,
 * who wrote it and when. A note about one turn or block jumps to that place,
 * where the same note is drawn inline with a link back here. A note that cites
 * a run of turns highlights them in the transcript and scrolls to the first.
 *
 * Nothing is drawn for a session without notes, so the transcript keeps the
 * top of the page.
 */
export function NotesPanel({ notes, onShowTurns }: { notes: readonly SessionNote[]; onShowTurns?: ((span: TurnSpan) => void) | undefined }) {
  const [unreachable, setUnreachable] = useState<string | null>(null);
  if (notes.length === 0) return null;

  const show = (note: SessionNote) => {
    const found = reveal(inlineNoteAnchor(note.id)) || (note.turnId ? reveal(turnAnchor(note.turnId)) : false);
    setUnreachable(found ? null : note.id);
  };

  return (
    <section className="notes-panel" aria-label="Notes">
      <h2 className="notes-panel-title">Notes <span className="meta">{plural(notes.length, 'note')}</span></h2>
      <ol className="notes-panel-list">
        {notes.map((note) => (
          <li key={note.id} id={panelNoteAnchor(note.id)} className={`notes-panel-item inline-note-${note.kind}`}>
            <div className="inline-note-head">
              <span className="tag">{noteKindLabel(note.kind)}</span>
              {note.topic ? <strong>{note.topic}</strong> : null}
              <span className="inline-note-author">{authorLabel(note.author)}</span>
              <time dateTime={note.createdAt}>{formatDate(note.createdAt)}</time>
              {note.turnId || note.blockId ? (
                <Button size="sm" variant="ghost" onClick={() => show(note)}>Show in transcript</Button>
              ) : note.span && onShowTurns ? (
                <Button size="sm" variant="ghost" onClick={() => onShowTurns({ ...note.span! })}>Show {spanLabel(note.span)}</Button>
              ) : <span className="meta">On the whole session</span>}
            </div>
            <Markdown text={note.text} />
            {unreachable === note.id ? (
              <p className="meta" role="status">This note is about a turn further down. Load more turns to reach it.</p>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
