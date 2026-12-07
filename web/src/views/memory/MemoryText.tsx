import { useMemo, type ReactNode } from 'react';
import { Markdown } from '../../components/Markdown';
import { Button } from '../../components/ui';
import { languageForPath } from '../../lib/highlight';
import { WIKI_PREFIX, directoryOf, isRelativeFileLink, memoryTypeOf, parseFrontmatter, resolveRelative, rewriteWikiLinks } from '../../lib/memory-markdown';
import type { MemoryDocument } from '../../lib/types';
import { CodeBlock } from '../session-detail/CodeBlock';

const RAW_KEY = 'memoar.memory.raw';

/** Whether files open raw. A per-browser convenience, so storage may fail. */
export function readRawPreference(): boolean {
  try { return window.localStorage.getItem(RAW_KEY) === 'true'; } catch { return false; }
}

export function writeRawPreference(raw: boolean): void {
  try { window.localStorage.setItem(RAW_KEY, String(raw)); } catch { /* the toggle still works for this page */ }
}

/** The Raw / Formatted switch in a document's header. */
export function RawToggle({ raw, onChange }: { raw: boolean; onChange: (raw: boolean) => void }) {
  return (
    <Button size="sm" variant="ghost" aria-pressed={raw} onClick={() => { writeRawPreference(!raw); onChange(!raw); }}>
      {raw ? 'Formatted' : 'Raw'}
    </Button>
  );
}

/** Sibling files a link can reach, by path and by name. */
export interface LinkTargets {
  byPath: Map<string, string>;
  /** Frontmatter `name` and file name without `.md`, both lowercased. */
  byName: Map<string, string>;
}

export function linkTargets(documents: MemoryDocument[], names: Map<string, string> = new Map()): LinkTargets {
  const byPath = new Map(documents.map((document) => [document.path, document.id]));
  const byName = new Map<string, string>();
  for (const document of documents) byName.set(document.title.replace(/\.md$/iu, '').toLocaleLowerCase(), document.id);
  for (const [name, id] of names) byName.set(name.toLocaleLowerCase(), id);
  return { byPath, byName };
}

/**
 * One memory file, formatted: frontmatter as a strip of labelled values, the
 * body as markdown, and links to sibling files opening them here. A link that
 * points at nothing the archive holds says so instead of going nowhere.
 */
export function MemoryText({ document, text, raw, targets, onOpen }: {
  document: MemoryDocument;
  text: string;
  raw: boolean;
  targets: LinkTargets;
  onOpen: (documentId: string) => void;
}) {
  const { fields, body } = useMemo(() => parseFrontmatter(text), [text]);
  const directory = directoryOf(document.path);

  if (raw) {
    return <CodeBlock code={text} language={languageForPath(document.path) ?? 'markdown'} className="code-block memory-text" />;
  }

  const link = (href: string, children: ReactNode): ReactNode => {
    let target: string | undefined;
    let wanted = href;
    if (href.startsWith(WIKI_PREFIX)) {
      wanted = decodeURIComponent(href.slice(WIKI_PREFIX.length));
      target = targets.byName.get(wanted.toLocaleLowerCase());
    } else if (isRelativeFileLink(href)) {
      target = targets.byPath.get(resolveRelative(directory, href));
    } else {
      return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
    }
    if (!target) return <span className="broken-link" title={`No captured memory file matches ${wanted}`}>{children}</span>;
    const id = target;
    return <a href={`#memory-${id}`} className="memory-link" onClick={(event) => { event.preventDefault(); onOpen(id); }}>{children}</a>;
  };

  const type = memoryTypeOf(fields);
  const strip = [
    ...(type ? [['Type', type]] : []),
    ...(fields.name ? [['Name', fields.name]] : []),
    ...(fields.description ? [['Description', fields.description]] : []),
  ];
  return (
    <div className="memory-rendered">
      {strip.length > 0 ? (
        <dl className="memory-meta-strip">
          {strip.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      ) : null}
      <Markdown text={rewriteWikiLinks(body)} link={link} />
    </div>
  );
}
