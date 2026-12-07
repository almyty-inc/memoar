/**
 * Reading the structure inside memory files: YAML frontmatter, the index
 * Claude Code keeps in MEMORY.md, and links between sibling files.
 *
 * Only what these files actually use is understood: flat `key: value` pairs
 * and one level of nesting, such as `metadata.type`. Anything else in the
 * frontmatter is left out of the metadata strip, never guessed at.
 */

export interface Frontmatter {
  /** Flattened: `type`, `name`, `metadata.type`. */
  fields: Record<string, string>;
  /** The text after the frontmatter, or all of it when there is none. */
  body: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/u.exec(trimmed);
  return quoted ? quoted[2]! : trimmed;
}

export function parseFrontmatter(text: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  if (!match) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  let parent: string | null = null;
  for (const line of match[1]!.split(/\r?\n/u)) {
    const entry = /^(\s*)([A-Za-z0-9_.-]+):\s*(.*)$/u.exec(line);
    if (!entry) continue;
    const [, indent, key, value] = entry;
    if (indent === '') {
      parent = value === '' ? key! : null;
      if (value !== '') fields[key!] = unquote(value!);
    } else if (parent && value !== '') {
      fields[`${parent}.${key!}`] = unquote(value!);
    }
  }
  return { fields, body: text.slice(match[0].length) };
}

/** feedback, project, reference or user, wherever the file put it. */
export function memoryTypeOf(fields: Record<string, string>): string | null {
  return fields.type ?? fields['metadata.type'] ?? null;
}

export interface IndexEntry {
  title: string;
  /** The link as written, such as `feedback_tests.md`. */
  target: string;
  /** The text after the link: what the entry is about. */
  hook: string;
}

/** `- [Title](file.md) — hook` lines, in order. Other lines are ignored. */
export function parseIndex(text: string): IndexEntry[] {
  const entries: IndexEntry[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?:[—–:-]\s*)?(.*)$/u.exec(line);
    if (match) entries.push({ title: match[1]!.trim(), target: match[2]!.trim(), hook: match[3]!.trim() });
  }
  return entries;
}

/** The prefix a `[[name]]` link is rewritten to, so the renderer can find it. */
export const WIKI_PREFIX = '#memoar-wiki:';

/**
 * `[[name]]` as a markdown link the renderer resolves by frontmatter name.
 * Code spans and fences are left alone.
 */
export function rewriteWikiLinks(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/u)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/gu,
      (_whole, name: string, label?: string) => `[${(label ?? name).trim()}](${WIKI_PREFIX}${encodeURIComponent(name.trim())})`)))
    .join('');
}

/** Whether a link points at a file beside this one rather than at the web. */
export function isRelativeFileLink(href: string): boolean {
  return !/^[a-z][a-z0-9+.-]*:/iu.test(href) && !href.startsWith('#') && !href.startsWith('/') && /\.md(?:#.*)?$/iu.test(href);
}

/** The directory a path is in, with either separator. */
export function directoryOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut < 0 ? '' : path.slice(0, cut);
}

/** A relative link resolved against a directory, `./` and `../` included. */
export function resolveRelative(directory: string, href: string): string {
  const separator = directory.includes('\\') && !directory.includes('/') ? '\\' : '/';
  const parts = directory.split(/[\\/]/u);
  for (const segment of href.replace(/#.*$/u, '').split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(decodeURIComponent(segment));
  }
  return parts.join(separator);
}
