import type { MemoryFact, MemoryFactKind } from '../../lib/types';

export const FACT_KIND_LABELS: Readonly<Record<MemoryFactKind, string>> = {
  fact: 'Fact',
  decision: 'Decision',
  convention: 'Convention',
  solution: 'Solution',
  environment: 'Environment',
};

export const FACT_ORIGIN_LABELS: Readonly<Record<MemoryFact['origin'], string>> = {
  manual: 'Saved by you',
  distillation: 'Suggested and saved',
  agent: 'Saved by an agent',
};
