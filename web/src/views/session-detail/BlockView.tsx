import { memo } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { cn } from '../../components/ui';
import type { ContentBlock } from '../../lib/types';
import { CodeBlock, DiffView } from './CodeBlock';
import { OrphanResult, ToolBlock } from './ToolBlock';
import type { ToolResult } from './transcript-model';

/** Fenced code becomes a highlighted block. Inline code stays inline. */
const markdown: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const language = /language-([\w+-]+)/u.exec(className ?? '')?.[1];
    const parts: unknown[] = Array.isArray(children) ? children : [children];
    const source = parts.filter((part): part is string => typeof part === 'string').join('').replace(/\n$/u, '');
    if (!language && !source.includes('\n')) return <code>{children}</code>;
    return <CodeBlock code={source} language={language} />;
  },
  a: ({ href, children }) => href === '#memoar-sandbox-file'
    ? <span>{children} <small className="meta">File link expired or unavailable outside the original chat</small></span>
    : <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
};

/** Parsing markdown is the dearest thing a message does, so it is done once per text. */
const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="markdown-body"><ReactMarkdown components={markdown} urlTransform={(url) => url.startsWith('sandbox:') ? '#memoar-sandbox-file' : defaultUrlTransform(url)}>{text}</ReactMarkdown></div>;
});

export function BlockView({ block, results, showThinking, onShowThinking }: {
  block: ContentBlock;
  /** Results by call id, so a call renders with its own output. */
  results: ReadonlyMap<string, ToolResult>;
  showThinking: boolean;
  /** Reveals thinking for the whole conversation, the way the toggle does. */
  onShowThinking: (value: boolean) => void;
}) {
  if (block.kind === 'thinking') {
    if (!showThinking) {
      return <button type="button" className="thinking-hidden" onClick={() => onShowThinking(true)}>Thinking hidden. Show</button>;
    }
    return <div className="thinking-block"><span className="thinking-label">Thinking</span><p>{block.text}</p></div>;
  }
  if (block.kind === 'text') return <Markdown text={block.text} />;
  if (block.kind === 'tool_call') return <ToolBlock call={block} result={results.get(block.callId)} />;
  if (block.kind === 'tool_result') return <OrphanResult result={block} />;
  if (block.kind === 'diff') return <DiffView path={block.path} oldText={block.oldText} newText={block.newText} />;
  if (block.kind === 'artifact') {
    return (
      <div className="artifact-block">
        <span className="mono">{block.name}</span>
        <span className="meta">
          {block.mediaType}{block.bytes !== undefined ? ` · ${block.bytes.toLocaleString('en')} bytes` : ''}
          {block.referenceOnly ? ' · File contents were not archived.' : ''}
        </span>
        {block.originalChat ? <a href={block.originalChat} target="_blank" rel="noreferrer noopener">Open original chat</a> : null}
      </div>
    );
  }
  return <div className={cn('system-block', block.kind === 'error' && 'system-error')}>{block.text}</div>;
}
