import { useEffect, useState } from 'react';
import { memoarApi } from '../../lib/api';
import type { Annotation } from '../../lib/types';

/** A finding the secret scanner recorded against this session, or a mask a person placed. */
export interface RedactionFinding {
  id: string;
  kind: string;
  preview: string;
}

export function readFindings(annotations: Annotation[]): RedactionFinding[] {
  return annotations
    .filter((annotation) => annotation.kind === 'redaction_mask')
    .map((annotation) => ({
      id: annotation.id,
      kind: typeof annotation.value.kind === 'string' ? annotation.value.kind : 'secret',
      preview: typeof annotation.value.preview === 'string' ? annotation.value.preview : '',
    }));
}

/**
 * One row per kind, most frequent first. A long session had 216 findings,
 * each its own row reading "Credential … Masked", which ran off the screen
 * and told the reader nothing the count does not.
 */
export function groupFindings(findings: readonly RedactionFinding[]): { kind: string; count: number; previews: string[] }[] {
  const groups = new Map<string, { count: number; previews: Set<string> }>();
  for (const finding of findings) {
    const group = groups.get(finding.kind) ?? { count: 0, previews: new Set<string>() };
    group.count += 1;
    // A few distinct examples, so the reader can tell what was caught.
    if (finding.preview && finding.preview !== '…' && group.previews.size < 3) group.previews.add(finding.preview);
    groups.set(finding.kind, group);
  }
  return [...groups]
    .map(([kind, group]) => ({ kind, count: group.count, previews: [...group.previews] }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/** "aws_access_key" is what the scanner calls it; this is what a person calls it. */
export function findingLabel(kind: string): string {
  return kind.replaceAll('_', ' ').replace(/^./u, (first) => first.toUpperCase());
}

/**
 * What the scan found in one session, read when `enabled` turns on. Null
 * while reading. A failure is reported, never shown as "nothing found": an
 * empty list would walk somebody into sharing an unscanned session.
 */
export function useFindings(sessionId: string, enabled: boolean): { findings: RedactionFinding[] | null; error: string | null } {
  const [state, setState] = useState<{ key: string; findings: RedactionFinding[] | null; error: string | null }>({ key: '', findings: null, error: null });
  useEffect(() => {
    if (!enabled || !sessionId) return undefined;
    let cancelled = false;
    void memoarApi.listAnnotations(sessionId)
      .then((response) => { if (!cancelled) setState({ key: sessionId, findings: readFindings(response.items), error: null }); })
      .catch((cause: unknown) => {
        if (!cancelled) setState({ key: sessionId, findings: null, error: cause instanceof Error ? cause.message : 'Findings could not be read' });
      });
    return () => { cancelled = true; };
  }, [enabled, sessionId]);
  return state.key === sessionId ? { findings: state.findings, error: state.error } : { findings: null, error: null };
}
