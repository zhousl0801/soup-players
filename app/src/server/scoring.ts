import type { FinalDraft, ResultRow, RubricResultItem } from '../shared/contracts.js';
import type { StoryDefinition } from './content.js';

export interface ScoreResult {
  score: number;
  coreCausal: number;
  reverse: number;
  items: RubricResultItem[];
}

function draftText(draft: FinalDraft): string {
  return [draft.event, draft.people, draft.motive, draft.twist].filter(Boolean).join(' ');
}

function coverage(items: RubricResultItem[]): number {
  if (!items.length) return 0;
  const total = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  const matched = items.filter((item) => item.matched).reduce((sum, item) => sum + item.weight, 0);
  return Number((matched / total).toFixed(3));
}

export function scoreSubmission(story: StoryDefinition, draft: FinalDraft): ScoreResult {
  const text = draftText(draft);
  const items = story.rubric.map((item) => ({
    id: item.id,
    kind: item.kind,
    core: item.core,
    reverse: item.reverse,
    weight: item.weight,
    matched: item.keys.some((key) => text.includes(key)),
  }));
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  const matchedWeight = items.filter((item) => item.matched).reduce((sum, item) => sum + item.weight, 0);
  return {
    score: Math.round((matchedWeight / totalWeight) * 100),
    coreCausal: coverage(items.filter((item) => item.kind === 'causal' && item.core)),
    reverse: coverage(items.filter((item) => item.reverse)),
    items,
  };
}

export function precisionForAttempts(submitCount: number): number {
  return submitCount <= 1 ? 100 : Math.max(60, 100 - (submitCount - 1) * 10);
}

export function rankRows<T extends Pick<ResultRow, 'score' | 'coreCausal' | 'reverse' | 'playerId' | 'submitCount'>>(
  rows: T[],
): T[] {
  return rows.slice().sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.coreCausal !== b.coreCausal) return b.coreCausal - a.coreCausal;
    if (a.reverse !== b.reverse) return b.reverse - a.reverse;
    const attemptsDiff = (a.submitCount ?? 1) - (b.submitCount ?? 1);
    if (attemptsDiff !== 0) return attemptsDiff;
    return a.playerId.localeCompare(b.playerId);
  });
}
