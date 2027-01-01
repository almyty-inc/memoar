import { spanOfValue, type TurnSpan } from './turn-span';
import type { Annotation, AnnotationAuthor } from './types';

/** A note or summary on a session, in the shape the session view draws it. */
export interface SessionNote {
  id: string;
  kind: 'note' | 'summary';
  text: string;
  topic: string | null;
  turnId?: string;
  blockId?: string;
  /** The turns the note was written from. A summary cites the whole session. */
  span?: TurnSpan;
  author: AnnotationAuthor | null;
  createdAt: string;
}

function spanEntry(value: Record<string, unknown>): { span?: TurnSpan } {
  const span = spanOfValue(value);
  return span ? { span } : {};
}

/** The keys a note keeps its words under, in the order the server reads them. */
const TEXT_KEYS = ['markdown', 'text', 'summary', 'body', 'note'] as const;

export function noteTextOf(value: Record<string, unknown>): string {
  for (const key of TEXT_KEYS) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return '';
}

/** The notes and summaries among a session's annotations, oldest first. Pins, tags and masks are not notes. */
export function notesOf(annotations: readonly Annotation[]): SessionNote[] {
  return annotations
    .filter((annotation) => annotation.kind === 'note' || annotation.kind === 'summary')
    .map((annotation) => ({
      id: annotation.id,
      kind: annotation.kind === 'summary' ? 'summary' as const : 'note' as const,
      text: noteTextOf(annotation.value),
      topic: typeof annotation.value.topic === 'string' && annotation.value.topic.trim() ? annotation.value.topic : null,
      ...(annotation.turnId ? { turnId: annotation.turnId } : {}),
      ...(annotation.blockId ? { blockId: annotation.blockId } : {}),
      ...spanEntry(annotation.value),
      author: annotation.author ?? null,
      createdAt: annotation.createdAt,
    }))
    .filter((note) => note.text !== '')
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
}

export const AUTHOR_KIND_LABELS: Readonly<Record<AnnotationAuthor['kind'] | 'unknown', string>> = {
  user: 'Person',
  api_key: 'API key',
  agent: 'Agent',
  unknown: 'Unknown author',
};

/** Who wrote it, in a few words: the person, the key, or the agent. */
export function authorLabel(author: AnnotationAuthor | null | undefined): string {
  if (!author) return AUTHOR_KIND_LABELS.unknown;
  const name = author.name.trim();
  if (author.kind === 'api_key') return name ? `API key ${name}` : 'API key';
  if (author.kind === 'agent') return name ? `${name} (agent)` : 'Agent';
  return name || 'Person';
}

export function noteKindLabel(kind: 'note' | 'summary'): string {
  return kind === 'summary' ? 'Summary' : 'Note';
}

/** The element a note's place in the transcript is drawn at. */
export const turnAnchor = (turnId: string) => `turn-${turnId}`;
export const inlineNoteAnchor = (noteId: string) => `inline-note-${noteId}`;
export const panelNoteAnchor = (noteId: string) => `note-${noteId}`;
