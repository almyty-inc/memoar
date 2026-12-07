import { useState, type ReactNode } from 'react';
import { formatNumber } from '../../components/ui';

/** Lines of a tool's output drawn before the reader asks for the rest. */
export const OUTPUT_PREVIEW_LINES = 200;

/** The first `limit` lines of `value`, and how many lines it has in all. */
export function headLines(value: string, limit: number): { head: string; total: number } {
  let total = 1;
  let cut = -1;
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) !== 10) continue;
    if (total === limit) cut = index;
    total += 1;
  }
  if (value.endsWith('\n')) total -= 1;
  return { head: cut >= 0 && total > limit ? value.slice(0, cut) : value, total };
}

/**
 * A long output, cut to its first lines with a button for the rest. A 5,000
 * line file read is highlighted only when somebody wants to see all of it.
 */
export function LongOutput({ text, render, limit = OUTPUT_PREVIEW_LINES }: {
  text: string;
  render: (shown: string) => ReactNode;
  limit?: number;
}) {
  const [all, setAll] = useState(false);
  const { head, total } = headLines(text, limit);
  if (all || total <= limit) return <>{render(text)}</>;
  return (
    <>
      {render(head)}
      <button type="button" className="output-more" onClick={() => setAll(true)}>
        Show all {formatNumber(total)} lines
      </button>
    </>
  );
}
