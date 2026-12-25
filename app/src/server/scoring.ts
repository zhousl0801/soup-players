import type { FinalDraft, ResultRow, RubricResultItem } from '../shared/contracts.js';
import type { RubricDefinition, StoryDefinition } from './content.js';

export interface ScoreResult {
  score: number;
  coreCausal: number;
  reverse: number;
  items: RubricResultItem[];
}

const CLAUSE_SPLIT_RE = /[，。！？；,;!?\n\r]+|(?:但是|但|不过|然而|可是|而是|却|其实|实际上|事实上|后来|反而|只是)/;
const NEGATION_PREFIX_RE = /(?:绝不可能|不可能|并未|并没有|并不|绝不是|绝非|并非|不是|没有|没能|没曾|未曾|不曾|并无|毫无|否认|不会|不存在|不认为|不觉得|不像|根本没|根本不|压根没|压根不|从未|从来没|从来不|没|不(?!同|一样|久|断|停|止|仅|但|料|慎|幸|知|得|由|禁|经意|约而同|安|适|详|明|清|稳|合|对劲|正常|舒服|甘|舍)|无(?!法|数|意|辜|关|论|奈|力|声|人|聊|事|形)|未(?!归|必|来|婚|成年|气绝|断气))/;

function draftText(draft: FinalDraft): string {
  return [draft.event, draft.people, draft.motive, draft.twist].filter(Boolean).join('\n');
}

function keyMatchesWithoutNegation(text: string, key: string): boolean {
  const clauses = text.split(CLAUSE_SPLIT_RE);
  for (const clause of clauses) {
    if (!clause) continue;
    let fromIndex = 0;
    while (fromIndex <= clause.length - key.length) {
      const idx = clause.indexOf(key, fromIndex);
      if (idx < 0) break;
      const prefix = clause.slice(Math.max(0, idx - 16), idx);
      if (!NEGATION_PREFIX_RE.test(prefix)) return true;
      fromIndex = idx + 1;
    }
  }
  return false;
}

function coverage(items: RubricResultItem[]): number {
  if (!items.length) return 0;
  const total = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  const matched = items.filter((item) => item.matched).reduce((sum, item) => sum + item.weight, 0);
  return Number((matched / total).toFixed(3));
}

function summarizeItems(items: RubricResultItem[]): ScoreResult {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  const matchedWeight = items.filter((item) => item.matched).reduce((sum, item) => sum + item.weight, 0);
  return {
    score: Math.round((matchedWeight / totalWeight) * 100),
    coreCausal: coverage(items.filter((item) => item.kind === 'causal' && item.core)),
    reverse: coverage(items.filter((item) => item.reverse)),
    items,
  };
}

export function rubricItemLabel(_story: StoryDefinition, item: RubricDefinition): string {
  const prefix = item.reverse
    ? '核心反转'
    : item.kind === 'causal' && item.core
      ? '核心因果'
      : item.kind === 'causal'
        ? '关键因果'
        : '事实要点';
  return `${prefix}：${item.keys.slice(0, 2).join(' / ')}`;
}

export function scoreFromMatchedIds(story: StoryDefinition, matchedIds: Iterable<string>): ScoreResult {
  const matchedSet = new Set(matchedIds);
  const items: RubricResultItem[] = story.rubric.map((item) => ({
    id: item.id,
    kind: item.kind,
    core: item.core,
    reverse: item.reverse,
    weight: item.weight,
    matched: matchedSet.has(item.id),
    label: rubricItemLabel(story, item),
  }));
  return summarizeItems(items);
}

export function scoreSubmission(story: StoryDefinition, draft: FinalDraft): ScoreResult {
  const text = draftText(draft);
  const items: RubricResultItem[] = story.rubric.map((item) => ({
    id: item.id,
    kind: item.kind,
    core: item.core,
    reverse: item.reverse,
    weight: item.weight,
    matched: item.keys.some((key) => keyMatchesWithoutNegation(text, key)),
    label: rubricItemLabel(story, item),
  }));
  return summarizeItems(items);
}

export function precisionForAttempts(submitCount: number): number {
  return submitCount <= 1 ? 100 : Math.max(60, 100 - (submitCount - 1) * 10);
}

export function rankRows<T extends Pick<ResultRow, 'score' | 'coreCausal' | 'reverse' | 'playerId' | 'submitCount'>>(
  rows: T[],
): T[] {
  const attemptsOf = (row: Pick<ResultRow, 'submitCount'>) => (
    typeof row.submitCount === 'number' && row.submitCount > 0 ? row.submitCount : Number.MAX_SAFE_INTEGER
  );
  return rows.slice().sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.coreCausal !== b.coreCausal) return b.coreCausal - a.coreCausal;
    if (a.reverse !== b.reverse) return b.reverse - a.reverse;
    const attemptsDiff = attemptsOf(a) - attemptsOf(b);
    if (attemptsDiff !== 0) return attemptsDiff;
    return a.playerId.localeCompare(b.playerId);
  });
}
