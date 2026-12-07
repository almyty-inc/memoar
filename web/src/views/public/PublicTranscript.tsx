import ReactMarkdown, { type Components } from 'react-markdown';
import { cn } from '../../components/ui';
import type { PublicBlock, PublicTurn } from '../../lib/public-share';
import { CodeBlock } from '../session-detail/CodeBlock';

const markdown: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const language = /language-([\w+-]+)/u.exec(className ?? '')?.[1];
    const parts: unknown[] = Array.isArray(children) ? children : [children];
    const source = parts.filter((part): part is string => typeof part === 'string').join('').replace(/\n$/u, '');
    if (!language && !source.includes('\n')) return <code>{children}</code>;
    return <CodeBlock code={source} language={language} />;
  },
  // A visitor's page links out, never to anything with the visitor's session.
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener nofollow">{children}</a>,
};

/** What the owner can do to the preview before publishing. Absent on the public page itself. */
export interface PreviewControls {
  hiddenTurns: ReadonlySet<string>;
  hiddenBlocks: ReadonlySet<string>;
  onToggleTurn: (id: string) => void;
  onToggleBlock: (id: string) => void;
}

function BlockBody({ block }: { block: PublicBlock }) {
  if (block.kind === 'text') return <div className="markdown-body"><ReactMarkdown components={markdown}>{block.text ?? ''}</ReactMarkdown></div>;
  if (block.kind === 'thinking') {
    return (
      <details className="public-fold">
        <summary>Thinking</summary>
        <p className="public-pre">{block.text}</p>
      </details>
    );
  }
  if (block.kind === 'tool_call' || block.kind === 'tool_result') {
    const label = `${block.kind === 'tool_call' ? 'Ran' : 'Output of'} ${block.name ?? 'a tool'}`;
    return (
      <details className="public-fold">
        <summary>{label}</summary>
        {block.text ? <CodeBlock code={block.text} language={block.language} /> : <p className="meta">No text</p>}
      </details>
    );
  }
  return <p className={cn('public-pre', block.kind === 'error' && 'public-error')}>{block.text}</p>;
}

const ROLE_LABEL: Record<PublicTurn['role'], string> = { user: 'Person', assistant: 'Agent', tool: 'Tool output', system: 'System' };

/**
 * A published conversation: messages in order, tool calls and outputs folded
 * shut, thinking folded too when the owner kept it.
 *
 * With controls it is the owner's preview, and each turn and each tool output
 * can be left out. What is left out stays on screen, dimmed and marked, so it
 * can be put back.
 */
export function PublicTranscript({ turns, controls }: { turns: readonly PublicTurn[]; controls?: PreviewControls }) {
  return (
    <ol className="public-turns">
      {turns.map((turn) => {
        const turnHidden = controls?.hiddenTurns.has(turn.id) ?? false;
        return (
          <li key={turn.id} className={cn('public-turn', `public-turn-${turn.role}`, turnHidden && 'public-hidden')}>
            <header className="public-turn-head">
              <span>{ROLE_LABEL[turn.role]}</span>
              {turnHidden ? <span className="meta">Not shown publicly</span> : null}
              {controls ? (
                <button type="button" className="public-toggle" onClick={() => controls.onToggleTurn(turn.id)}>
                  {turnHidden ? 'Show this turn' : 'Hide this turn'}
                </button>
              ) : null}
            </header>
            {turn.blocks.map((block) => {
              const blockHidden = controls?.hiddenBlocks.has(block.id) ?? false;
              return (
                <div key={block.id} className={cn('public-block', blockHidden && 'public-hidden')}>
                  <BlockBody block={block} />
                  {controls && block.kind === 'tool_result' ? (
                    <button type="button" className="public-toggle" onClick={() => controls.onToggleBlock(block.id)}>
                      {blockHidden ? 'Show this output' : 'Hide this output'}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </li>
        );
      })}
    </ol>
  );
}
