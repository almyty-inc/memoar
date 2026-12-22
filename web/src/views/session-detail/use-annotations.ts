import { useCallback, useEffect, useState } from 'react';
import { memoarApi } from '../../lib/api';
import { notesOf, type SessionNote } from '../../lib/notes';

const NO_NOTES: SessionNote[] = [];

/**
 * The session's pin, tags and notes, which live as annotations, so the current
 * state is read rather than assumed. The summary's own tag array is never
 * filled by the server.
 *
 * Notes and summaries are read from the same request: they were fetched with
 * the pin and the tags and then dropped, so a note an agent left was in the
 * browser and nowhere on the page.
 */
export function useSessionAnnotations(
  sessionId: string,
  setBusyAction: (action: string | null) => void,
  setActionError: (error: string | null) => void,
) {
  const [pinId, setPinId] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [notes, setNotes] = useState<SessionNote[]>(NO_NOTES);
  const [generation, setGeneration] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void memoarApi.listAnnotations(sessionId)
      .then((page) => {
        if (!active) return;
        setLoadFailed(false);
        setPinId(page.items.find((annotation) => annotation.kind === 'pin')?.id ?? null);
        setTags(page.items
          .filter((annotation) => annotation.kind === 'tag')
          .map((annotation) => (typeof annotation.value.label === 'string' ? annotation.value.label : ''))
          .filter((label) => label.length > 0));
        const found = notesOf(page.items);
        setNotes(found.length ? found : NO_NOTES);
      })
      .catch(() => {
        // Keep the last successful snapshot if a refresh fails.
        if (active) setLoadFailed(true);
      });
    return () => { active = false; };
  }, [sessionId, generation]);

  /** Reads them again, after something on the page wrote a note. */
  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  const togglePin = async () => {
    setBusyAction('pin');
    setActionError(null);
    try {
      if (pinId) {
        await memoarApi.deleteAnnotation(pinId);
        setPinId(null);
      } else {
        const created = await memoarApi.createAnnotation({ sessionId, kind: 'pin', value: {} });
        setPinId(created.id);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Pin could not be updated');
    } finally {
      setBusyAction(null);
    }
  };

  return { pinId, tags, notes, loadFailed, reload, togglePin };
}
