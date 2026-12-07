import { memoryTypeOf, parseFrontmatter, type IndexEntry } from '../../lib/memory-markdown';
import type { MemoryDocument } from '../../lib/types';

/** The types Claude Code gives its memory entries, in the order they are shown. */
export const MEMORY_TYPE_ORDER = ['feedback', 'project', 'user', 'reference', 'other'] as const;

const TYPE_LABELS: Readonly<Record<string, string>> = {
  feedback: 'Feedback',
  project: 'Project',
  user: 'User',
  reference: 'Reference',
  other: 'No type',
};

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

export interface FolderEntry {
  document: MemoryDocument;
  title: string;
  hook: string;
  type: string;
}

/**
 * Each entry file as a fact: its title and hook from the index line that
 * points at it, else from its own frontmatter, else its file name.
 */
export function folderEntries(documents: MemoryDocument[], texts: Map<string, string>, indexed: Map<string, IndexEntry>): FolderEntry[] {
  return documents.map((document) => {
    const { fields } = parseFrontmatter(texts.get(document.id) ?? '');
    const line = indexed.get(document.path);
    const declared = memoryTypeOf(fields);
    return {
      document,
      title: line?.title ?? fields.name ?? document.title.replace(/\.md$/iu, ''),
      hook: line?.hook || fields.description || '',
      type: declared && (MEMORY_TYPE_ORDER as readonly string[]).includes(declared) ? declared : 'other',
    };
  });
}
