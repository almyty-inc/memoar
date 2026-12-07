import type { ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from '../views/session-detail/CodeBlock';

/**
 * Markdown as the transcript shows it: the same `markdown-body` styles, fenced
 * code through the same highlighted block, inline code inline. Tables, task
 * lists and strikethrough come from GitHub-flavoured markdown, which memory
 * files use.
 *
 * `link` lets a caller decide what a link does, so a memory file can open the
 * file it points at instead of leaving the page.
 */
export function Markdown({ text, link }: {
  text: string;
  link?: ((href: string, children: ReactNode) => ReactNode) | undefined;
}) {
  const components: Components = {
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const language = /language-([\w+-]+)/u.exec(className ?? '')?.[1];
      const parts: unknown[] = Array.isArray(children) ? children : [children];
      const source = parts.filter((part): part is string => typeof part === 'string').join('').replace(/\n$/u, '');
      if (!language && !source.includes('\n')) return <code>{children}</code>;
      return <CodeBlock code={source} language={language} />;
    },
    a: ({ href, children }) => (link && href !== undefined
      ? <>{link(href, children)}</>
      : <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>),
  };
  return <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown></div>;
}
