import { memo } from 'react';
import { Markdown } from '../../components/Markdown';
import { formatTime } from '../../components/ui';
import { authorLabel, inlineNoteAnchor, noteKindLabel, panelNoteAnchor, type SessionNote } from '../../lib/notes';
import { reveal } from './reveal';

/**
 * Notes drawn at the place in the transcript they are about. Each links back
 * to its entry in the notes panel above the transcript.
 *
 * Memoised on the list, which `placeNotes` keeps identical while the notes of
 * this turn do not change, so a turn's row redraws for its own notes only.
 */
export const InlineNotes = memo(function InlineNotes({ notes }: { notes: readonly SessionNote[] }) {
  return (
    <aside className="inline-notes" aria-label={notes.length === 1 ? 'Note on this part' : 'Notes on this part'}>
      {notes.map((note) => (
        <div key={note.id} id={inlineNoteAnchor(note.id)} className={`inline-note inline-note-${note.kind}`}>
          <div className="inline-note-head">
            <span className="tag">{noteKindLabel(note.kind)}</span>
            {note.topic ? <strong>{note.topic}</strong> : null}
            <span className="inline-note-author">{authorLabel(note.author)}</span>
            <time dateTime={note.createdAt}>{formatTime(note.createdAt)}</time>
            <a
              href={`#${panelNoteAnchor(note.id)}`}
              className="inline-note-link"
              onClick={(event) => { if (reveal(panelNoteAnchor(note.id))) event.preventDefault(); }}
            >
              In notes
            </a>
          </div>
          <Markdown text={note.text} />
        </div>
      ))}
    </aside>
  );
});
