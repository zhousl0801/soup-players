import {
  HINT_PRECISION_PENALTY,
  type FinalDraft,
  type KeyMoment,
  type PlayerContribution,
  type PlayerView,
  type ResultAward,
  type ResultRow,
  type RubricMatchStatus,
  type RubricResultItem,
} from '../shared/contracts.js';
import type { RubricDefinition, StoryDefinition } from './content.js';
import type { RoomInternal } from './types.js';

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

function earnedWeightFor(weight: number, status: RubricMatchStatus): number {
  if (status === 'full') return weight;
  if (status === 'partial') return Math.round(weight * 0.5);
  return 0;
}

function coverage(items: RubricResultItem[]): number {
  if (!items.length) return 0;
  const total = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  const earned = items.reduce(
    (sum, item) => sum + (item.earnedWeight ?? (item.matched ? item.weight : 0)),
    0,
  );
  return Number((earned / total).toFixed(3));
}

function summarizeItems(items: RubricResultItem[]): ScoreResult {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0) || 1;
  const earnedWeight = items.reduce(
    (sum, item) => sum + (item.earnedWeight ?? (item.matched ? item.weight : 0)),
    0,
  );
  return {
    score: Math.round((earnedWeight / totalWeight) * 100),
    coreCausal: coverage(items.filter((item) => item.kind === 'causal' && item.core)),
    reverse: coverage(items.filter((item) => item.reverse)),
    items,
  };
}

function bestMatchingFactStatement(story: StoryDefinition, item: RubricDefinition): string | undefined {
  let bestScore = 0;
  let bestStatement: string | undefined;
  for (const fact of story.facts) {
    let score = 0;
    for (const key of item.keys) {
      if (fact.statement.includes(key)) score += 3;
      if (fact.patterns.some((pattern) => pattern === key)) score += 4;
      else if (fact.patterns.some((pattern) => pattern.includes(key) || key.includes(pattern))) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestStatement = fact.statement;
    }
  }
  return bestScore >= 2 ? bestStatement : undefined;
}

export function rubricItemLabel(story: StoryDefinition, item: RubricDefinition): string {
  const prefix = item.reverse
    ? '核心反转'
    : item.kind === 'causal' && item.core
      ? '核心因果'
      : item.kind === 'causal'
        ? '关键因果'
        : '事实要点';
  const natural = bestMatchingFactStatement(story, item);
  return `${prefix}：${natural ?? item.keys.slice(0, 2).join(' / ')}`;
}

export function scoreFromItemStatuses(
  story: StoryDefinition,
  statuses: Record<string, RubricMatchStatus>,
): ScoreResult {
  const items: RubricResultItem[] = story.rubric.map((item) => {
    const status: RubricMatchStatus = statuses[item.id] ?? 'miss';
    const earned = earnedWeightFor(item.weight, status);
    return {
      id: item.id,
      kind: item.kind,
      core: item.core,
      reverse: item.reverse,
      weight: item.weight,
      matched: status === 'full',
      matchStatus: status,
      earnedWeight: earned,
      label: rubricItemLabel(story, item),
    };
  });
  return summarizeItems(items);
}

export function scoreFromMatchedIds(story: StoryDefinition, matchedIds: Iterable<string>): ScoreResult {
  const statuses: Record<string, RubricMatchStatus> = {};
  for (const id of matchedIds) statuses[id] = 'full';
  return scoreFromItemStatuses(story, statuses);
}

export function scoreSubmission(story: StoryDefinition, draft: FinalDraft): ScoreResult {
  const text = draftText(draft);
  const statuses: Record<string, RubricMatchStatus> = {};
  for (const item of story.rubric) {
    statuses[item.id] = item.keys.some((key) => keyMatchesWithoutNegation(text, key)) ? 'full' : 'miss';
  }
  return scoreFromItemStatuses(story, statuses);
}

export function precisionForAttempts(submitCount: number, hintCount = 0): number {
  const attemptPenalty = Math.min(40, Math.max(0, submitCount - 1) * 10);
  const hintPenalty = Math.max(0, hintCount) * HINT_PRECISION_PENALTY;
  return Math.max(50, 100 - attemptPenalty - hintPenalty);
}

export function computeFinalScore(params: {
  contentScore: number;
  contradictionPenalty?: number;
  precisionScore: number;
  earlyBonus?: number;
}): number {
  if (params.contentScore <= 0) return 0;
  const adjustedContent = Math.max(0, params.contentScore - Math.max(0, params.contradictionPenalty ?? 0));
  if (adjustedContent <= 0) return 0;
  const base = Math.round(adjustedContent * (params.precisionScore / 100));
  const bonus = Math.max(0, params.earlyBonus ?? 0);
  return Math.min(100, base + bonus);
}

export function rankRows<
  T extends Pick<ResultRow, 'score' | 'coreCausal' | 'reverse' | 'playerId' | 'submitCount' | 'questionsAtSubmit'>,
>(
  rows: T[],
): T[] {
  const attemptsOf = (row: Pick<ResultRow, 'submitCount'>) => (
    typeof row.submitCount === 'number' && row.submitCount > 0 ? row.submitCount : Number.MAX_SAFE_INTEGER
  );
  const questionMarkOf = (row: Pick<ResultRow, 'questionsAtSubmit'>) => (
    typeof row.questionsAtSubmit === 'number' ? row.questionsAtSubmit : Number.MAX_SAFE_INTEGER
  );
  return rows.slice().sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.coreCausal !== b.coreCausal) return b.coreCausal - a.coreCausal;
    if (a.reverse !== b.reverse) return b.reverse - a.reverse;
    const attemptsDiff = attemptsOf(a) - attemptsOf(b);
    if (attemptsDiff !== 0) return attemptsDiff;
    const qDiff = questionMarkOf(a) - questionMarkOf(b);
    if (qDiff !== 0) return qDiff;
    return a.playerId.localeCompare(b.playerId);
  });
}

export function analyzeRoundProcess(room: RoomInternal): {
  contributions: Record<string, PlayerContribution>;
  keyMoments: KeyMoment[];
  totalQuestions: number;
} {
  const contributions: Record<string, PlayerContribution> = {};
  for (const player of room.players) {
    contributions[player.id] = {
      totalQuestions: 0,
      advancingQuestions: 0,
      keyHitCount: 0,
      keyHitNumbers: [],
      factClueCount: 0,
    };
  }

  const factById = new Map((room.lockedStory?.facts ?? []).map((fact) => [fact.factId, fact]));
  const questionById = new Map<string, { number: number; actorId: string; text: string }>();
  let totalQuestions = 0;

  for (const event of room.timeline) {
    if (event.type === 'question') {
      totalQuestions += 1;
      questionById.set(event.questionId, { number: event.number, actorId: event.actorId, text: event.text });
      const stats = contributions[event.actorId];
      if (stats) stats.totalQuestions += 1;
    }
  }

  const discoveredFacts = new Set<string>();
  const keyMoments: KeyMoment[] = [];

  for (const event of room.timeline) {
    if (event.type !== 'answer') continue;
    const question = questionById.get(event.questionId);
    if (!question) continue;
    const decision = room.decisions[event.questionId];
    const effectiveType = decision?.answerType ?? event.answerType;
    const stats = contributions[question.actorId];
    const isAdvancing = ['yes', 'no', 'both'].includes(effectiveType);
    if (isAdvancing && stats) {
      stats.advancingQuestions += 1;
    }
    if (!isAdvancing || !decision) continue;

    const hitFactIds = [
      ...(decision.factId ? [decision.factId] : []),
      ...(decision.coveredFactIds ?? []),
    ];
    const newlyDiscovered: string[] = [];
    for (const factId of hitFactIds) {
      if (!discoveredFacts.has(factId)) {
        discoveredFacts.add(factId);
        newlyDiscovered.push(factId);
      }
    }
    if (newlyDiscovered.length > 0) {
      if (stats) {
        stats.keyHitCount += newlyDiscovered.length;
        if (!stats.keyHitNumbers.includes(question.number)) {
          stats.keyHitNumbers.push(question.number);
        }
      }
      const primaryFact = factById.get(newlyDiscovered[0]!);
      if (primaryFact) {
        keyMoments.push({
          questionId: event.questionId,
          questionNumber: question.number,
          actorId: question.actorId,
          questionText: question.text,
          factStatement: primaryFact.statement,
        });
      }
    }
  }

  for (const clue of room.clues) {
    if (clue.kind !== 'fact') continue;
    const stats = contributions[clue.creatorId];
    if (stats) stats.factClueCount += 1;
  }

  return { contributions, keyMoments, totalQuestions };
}

export function buildRoundAwards(params: {
  rows: ResultRow[];
  winnerIds: string[];
  contributions: Record<string, PlayerContribution>;
  players: PlayerView[];
}): ResultAward[] {
  const { rows, winnerIds, contributions, players } = params;
  const awards: ResultAward[] = [];
  const rowByPlayer = new Map(rows.map((row) => [row.playerId, row]));

  // 1. 最佳推理（总分第 1 名）
  if (winnerIds.length > 0) {
    const primaryWinner = winnerIds[0]!;
    const winnerRow = rowByPlayer.get(primaryWinner);
    const suffix = winnerIds.length > 1 ? `（与 ${winnerIds.length - 1} 人并列）` : '';
    awards.push({
      id: 'best_deduction',
      title: '最佳推理',
      playerId: primaryWinner,
      detail: `${winnerRow?.score ?? 0} 分夺得本轮最佳${suffix}`,
    });
  }

  // 2. 破冰神探（首次撬开关键事实最多）
  const icebreakerCandidates = players
    .map((player) => ({ player, stats: contributions[player.id] }))
    .filter((entry): entry is { player: PlayerView; stats: PlayerContribution } => Boolean(entry.stats && entry.stats.keyHitCount > 0))
    .sort((a, b) => (
      b.stats.keyHitCount - a.stats.keyHitCount
      || b.stats.advancingQuestions - a.stats.advancingQuestions
      || a.player.seat - b.player.seat
    ));
  if (icebreakerCandidates.length > 0) {
    const top = icebreakerCandidates[0]!;
    const refs = top.stats.keyHitNumbers.slice(0, 3).map((num) => `#Q${num}`).join('、');
    awards.push({
      id: 'icebreaker',
      title: '破冰神探',
      playerId: top.player.id,
      detail: `首次撬开 ${top.stats.keyHitCount} 条关键事实${refs ? `（${refs}）` : ''}`,
    });
  }

  // 3. 一眼洞穿（0 提示 + 1 次提交 + 高分还原，最早锁定者）
  const sharpCandidates = rows
    .filter((row) => (
      row.status === 'locked'
      && row.score >= 80
      && (row.submitCount ?? 1) === 1
      && (row.hintsUsedAtSubmit ?? 0) === 0
      && row.reverse >= 0.5
    ))
    .sort((a, b) => (
      (a.questionsAtSubmit ?? Number.MAX_SAFE_INTEGER) - (b.questionsAtSubmit ?? Number.MAX_SAFE_INTEGER)
      || b.score - a.score
      || a.playerId.localeCompare(b.playerId)
    ));
  if (sharpCandidates.length > 0) {
    const top = sharpCandidates[0]!;
    const atQ = typeof top.questionsAtSubmit === 'number' && top.questionsAtSubmit > 0
      ? `第 #Q${top.questionsAtSubmit} 问 `
      : '';
    awards.push({
      id: 'sharp_insight',
      title: '一眼洞穿',
      playerId: top.playerId,
      detail: `${atQ}0 提示一次锁定核心真相`,
    });
  }

  // 4. 细节捕手（整理已确认线索最多）
  const clueCandidates = players
    .map((player) => ({ player, stats: contributions[player.id] }))
    .filter((entry): entry is { player: PlayerView; stats: PlayerContribution } => Boolean(entry.stats && entry.stats.factClueCount > 0))
    .sort((a, b) => b.stats.factClueCount - a.stats.factClueCount || a.player.seat - b.player.seat);
  if (clueCandidates.length > 0) {
    const top = clueCandidates[0]!;
    awards.push({
      id: 'clue_hunter',
      title: '细节捕手',
      playerId: top.player.id,
      detail: `整理收录 ${top.stats.factClueCount} 条已确认线索`,
    });
  }

  return awards;
}

export function buildFallbackRoundSummary(params: {
  rows: ResultRow[];
  winnerIds: string[];
  totalQuestions: number;
  hintCount: number;
  players: PlayerView[];
}): string {
  const { rows, winnerIds, totalQuestions, hintCount, players } = params;
  const nameOf = (id: string) => players.find((player) => player.id === id)?.nickname ?? '成员';
  const baseStats = `全房共用 ${totalQuestions} 问${hintCount === 0 ? '、0 次提示' : `、${hintCount} 次提示`}完成本局。`;
  if (winnerIds.length === 0) {
    return `${baseStats}本轮暂无成员还原核心真相，不妨复盘一下关键推理路径。`;
  }
  const topScore = rows.find((row) => winnerIds.includes(row.playerId))?.score ?? 0;
  const winnerNames = winnerIds.map(nameOf).join('、');
  return `${baseStats}${winnerNames}以 ${topScore} 分拿下了最接近真相的还原。`;
}
