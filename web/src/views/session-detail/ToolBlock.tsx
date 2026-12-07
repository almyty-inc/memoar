import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn, plural } from '../../components/ui';
import { languageForPath } from '../../lib/highlight';
import type { ContentBlock } from '../../lib/types';
import { CodeBlock, DiffView } from './CodeBlock';
import { LongOutput } from './LongOutput';
import type { ToolResult } from './transcript-model';

type ToolCall = Extract<ContentBlock, { kind: 'tool_call' }>;
type Kind = 'shell' | 'read' | 'edit' | 'write' | 'patch' | 'search' | 'other';

const KINDS: Array<[Kind, RegExp]> = [
  ['shell', /^(bash|shell|sh|exec_command|run_terminal_cmd|local_shell|terminal|run_shell_command)$/u],
  ['read', /^(read|read_file|view|cat|open_file|view_file)$/u],
  ['patch', /^(apply_patch)$/u],
  ['write', /^(write|write_file|create_file)$/u],
  ['edit', /^(edit|multiedit|str_replace|str_replace_editor|edit_file|replace)$/u],
  ['search', /^(grep|glob|search|find|ls|list_dir|codebase_search|web_search|websearch|webfetch|fetch)$/u],
];

export function toolKind(name: string): Kind {
  const key = name.toLocaleLowerCase();
  return KINDS.find(([, pattern]) => pattern.test(key))?.[0] ?? 'other';
}

function text(data: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === 'string' && value) return value;
    if (Array.isArray(value) && value.every((part) => typeof part === 'string')) return value.join(' ');
  }
  return '';
}

/** The argument worth showing on the one line: a path, a command, a pattern. */
function preview(call: ToolCall): string {
  const fromKeys = text(call.data, 'command', 'cmd', 'file_path', 'path', 'target_file', 'pattern', 'query', 'url', 'description');
  if (fromKeys) return fromKeys;
  const first = Object.values(call.data).find((value) => typeof value === 'string');
  return typeof first === 'string' ? first : '';
}

function lineCount(value: string): number {
  if (!value) return 0;
  let count = 1;
  const end = value.endsWith('\n') ? value.length - 1 : value.length;
  for (let index = 0; index < end; index += 1) if (value.charCodeAt(index) === 10) count += 1;
  return count;
}

/** The last thing a command printed, which is usually its verdict. */
function lastLine(value: string): string {
  const trimmed = value.trimEnd();
  const line = trimmed.slice(trimmed.lastIndexOf('\n') + 1).trim();
  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

/**
 * One step: a dot for how it went, what was done, and the outcome on the
 * right. It opens onto what it produced, when it produced anything.
 *
 * The body is a function and is only drawn once the step is open. A closed
 * step used to highlight its whole output anyway, so a page of file reads paid
 * for every file before the reader saw a line.
 */
function Step({ result, label, outcome, body, open: initiallyOpen = false }: {
  result: ToolResult | undefined;
  label: ReactNode;
  outcome?: string | undefined;
  body?: (() => ReactNode) | undefined;
  open?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const failed = result?.status === 'error';
  const dot = <span className={cn('dot', result ? (failed ? 'dot-danger' : 'dot-ok') : '')} aria-hidden="true" />;
  const end = outcome ? <em className={cn('step-outcome', failed ? 'is-failed' : result ? 'is-ok' : '')}>{outcome}</em> : null;
  const status = failed ? <span className="sr-only">failed</span> : null;
  if (!body) return <div className="step">{dot}<span className="step-label">{label}</span>{status}{end}</div>;
  return (
    <details className="tool-block step-block" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="step">{dot}<span className="step-label">{label}</span>{status}{end}<ChevronRight size={13} className="tool-chevron" aria-hidden="true" /></summary>
      {open ? <div className="tool-body">{body()}</div> : null}
    </details>
  );
}

/**
 * A tool call drawn by what it did, with its result folded in: a command as
 * "Ran …" with its last line, an edit as a diff, a read as the path and how
 * long the file was.
 */
export function ToolBlock({ call, result }: { call: ToolCall; result?: ToolResult | undefined }) {
  const kind = toolKind(call.name);
  const failed = result?.status === 'error';
  const output = result?.text ?? '';

  if (kind === 'shell') {
    const command = text(call.data, 'command', 'cmd') || preview(call);
    return (
      <Step result={result} label={<>Ran <code>{command}</code></>} outcome={failed ? lastLine(output) || 'failed' : lastLine(output)}
        body={output ? () => <LongOutput text={output} render={(shown) => <CodeBlock code={shown} copy={false} className="code-block code-flush terminal-block" />} /> : undefined} />
    );
  }

  if (kind === 'edit' || kind === 'write') {
    const path = text(call.data, 'file_path', 'path', 'target_file') || call.name;
    const oldText = kind === 'write' ? '' : text(call.data, 'old_string', 'old_str', 'oldText');
    const newText = text(call.data, kind === 'write' ? 'content' : 'new_string', 'new_str', 'newText', 'contents');
    if (oldText || newText) {
      return (
        <div className="tool-edit">
          <DiffView path={path} oldText={oldText} newText={newText} />
          {failed ? <p className="tool-note text-danger">{output || 'The edit failed.'}</p> : null}
        </div>
      );
    }
  }

  if (kind === 'patch') {
    const patch = text(call.data, 'input', 'patch');
    return (
      <Step result={result} label={<>Patched {plural(lineCount(patch), 'line')}</>} outcome={failed ? 'failed' : undefined} open
        body={() => <LongOutput text={patch} render={(shown) => <CodeBlock code={shown} language="diff" copy={false} className="code-block code-flush" />} />} />
    );
  }

  if (kind === 'read') {
    const path = preview(call);
    return (
      <Step result={result} label={<>Read <code>{path}</code></>} outcome={failed ? 'failed' : output ? plural(lineCount(output), 'line') : undefined}
        body={output ? () => <LongOutput text={output} render={(shown) => <CodeBlock code={shown} language={languageForPath(path)} copy={false} className="code-block code-flush" />} /> : undefined} />
    );
  }

  const arg = preview(call);
  return (
    <Step result={result} label={<>{call.name}{arg ? <> <code>{arg}</code></> : null}</>} outcome={failed ? 'failed' : output ? plural(lineCount(output), 'line') : undefined}
      body={() => (
        <>
          <CodeBlock code={JSON.stringify(call.data, null, 2)} language="json" copy={false} className="code-block code-flush" />
          {output ? <LongOutput text={output} render={(shown) => <pre className={cn('tool-output', failed && 'text-danger')}>{shown}</pre>} /> : null}
        </>
      )} />
  );
}

/** A result whose call is not in the session, shown on its own. */
export function OrphanResult({ result }: { result: ToolResult }) {
  return (
    <Step result={result} label={result.status === 'error' ? 'Tool error' : 'Tool result'} outcome={plural(lineCount(result.text), 'line')}
      body={() => <LongOutput text={result.text} render={(shown) => <pre className={cn('tool-output', result.status === 'error' && 'text-danger')}>{shown}</pre>} />} />
  );
}
