import type { AnswerType, HintFocus } from '../../shared/contracts.js';
import type { FactDefinition, StoryDefinition } from '../content.js';
import type { GeneratedHint, HintGenerationRequest, UnderstandRequest } from '../host.js';
import { rubricItemLabel } from '../scoring.js';
import { assertDomain, type RoomInternal } from '../types.js';
import { ANSWER_TEXT } from './adjudicator.js';

/** Builds a fresh DTO instead of passing the room or raw timeline to a model. */
export function buildUnderstandRequest(room: RoomInternal, questionId: string): UnderstandRequest {
  const story = room.lockedStory;
  const question = room.timeline.find((event) => event.type === 'question' && event.questionId === questionId);
  assertDomain(story && question?.type === 'question', 'QUESTION_NOT_FOUND', '问题或锁定题库不存在');
  const history: UnderstandRequest['history'] = [];
  for (const event of room.timeline) {
    if (event.type !== 'answer' || event.questionId === questionId) continue;
    const effectiveAnswerType = room.decisions[event.questionId]?.answerType ?? event.answerType;
    if (!['yes', 'no', 'both', 'irrelevant', 'unknown'].includes(effectiveAnswerType)) continue;
    const source = room.timeline.find((item) => item.type === 'question' && item.questionId === event.questionId);
    if (source?.type !== 'question') continue;
    const answerText = effectiveAnswerType === event.answerType ? event.text : ANSWER_TEXT[effectiveAnswerType];
    history.push({ questionId: event.questionId, question: source.text, answer: answerText });
  }
  return {
    questionId,
    question: question.text,
    story: {
      storyId: story.storyId,
      title: story.title,
      noodle: story.noodle,
      bankVersion: story.bankVersion,
      schemaVersion: story.schemaVersion,
      promptVersion: story.promptVersion,
      modelPolicyVersion: story.modelPolicyVersion,
    },
    truth: story.answer,
    factOptions: story.facts.map((fact) => ({
      factId: fact.factId,
      type: fact.type,
      statement: fact.statement,
      patterns: [...fact.patterns],
    })),
    history,
  };
}

const FOCUS_FACT_TYPES: Record<Exclude<HintFocus, 'auto'>, Array<FactDefinition['type']>> = {
  people: ['人物'],
  timeline: ['时间', '地点'],
  motive: ['动机', '因果'],
  anomaly: ['手法', '其他', '因果'],
};

const FOCUS_LABEL_MAP: Record<HintFocus, string> = {
  auto: '主理人判断',
  people: '人物关系',
  timeline: '时间经过',
  motive: '核心动机',
  anomaly: '关键异常',
};

function normalizeHintText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export function coveredFactIdsForRoom(room: RoomInternal): Set<string> {
  const covered = new Set<string>();
  for (const decision of Object.values(room.decisions)) {
    if (!['yes', 'no', 'both'].includes(decision.answerType)) continue;
    if (decision.factId) covered.add(decision.factId);
    for (const id of decision.coveredFactIds ?? []) covered.add(id);
  }
  return covered;
}

/** Smart skip fallback: skips milestones whose required facts are already covered by public Q&A. */
export function pickSmartFallbackHint(room: RoomInternal, level: 1 | 2 | 3, focus: HintFocus = 'auto'): GeneratedHint {
  const story = room.lockedStory;
  assertDomain(story, 'GAME_ONLY', '当前没有锁定题目');
  const covered = coveredFactIdsForRoom(room);
  const usedTexts = new Set(
    room.timeline
      .filter((event) => event.type === 'hint')
      .map((event) => normalizeHintText(event.text)),
  );
  const factById = new Map(story.facts.map((fact) => [fact.factId, fact]));

  const isUnused = (text: string) => !usedTexts.has(normalizeHintText(text));
  const isUncoveredMilestone = (milestone: StoryDefinition['milestones'][number]) =>
    !milestone.requiredFactIds.every((id) => covered.has(id));

  let chosenText: string | undefined;

  // 1. If a specific focus is requested, prefer an uncovered milestone linked to that fact dimension.
  if (focus !== 'auto') {
    const targetTypes = FOCUS_FACT_TYPES[focus];
    const focused = story.milestones.find((milestone) => (
      isUncoveredMilestone(milestone)
      && isUnused(milestone.guide)
      && milestone.requiredFactIds.some((id) => {
        const type = factById.get(id)?.type;
        return Boolean(type && targetTypes.includes(type));
      })
    ));
    if (focused) chosenText = focused.guide;
  }

  // 2. Otherwise pick the first uncovered milestone whose guide has not been shown yet.
  if (!chosenText) {
    const nextUncovered = story.milestones.find((milestone) => isUncoveredMilestone(milestone) && isUnused(milestone.guide));
    if (nextUncovered) chosenText = nextUncovered.guide;
  }

  // 3. If all milestones are covered, prefer the highest unused manual hint (closer to the final twist).
  if (!chosenText) {
    const highToLow = [...story.manualHints].reverse();
    chosenText = highToLow.find((text) => isUnused(text));
  }

  // 4. Final guarantee: requested level hint or any remaining manual hint.
  if (!chosenText) {
    chosenText = story.manualHints[level - 1] ?? story.manualHints[story.manualHints.length - 1]!;
  }

  return {
    text: chosenText,
    ...(focus !== 'auto' ? { focusLabel: FOCUS_LABEL_MAP[focus] } : {}),
    source: 'fallback',
  };
}

/** Builds a strict whitelist hint request DTO: public Q&A and prior hints only (no discussion, hypotheses, or drafts). */
export function buildHintRequest(room: RoomInternal, level: 1 | 2 | 3, focus: HintFocus = 'auto'): HintGenerationRequest {
  const story = room.lockedStory;
  assertDomain(story, 'GAME_ONLY', '当前没有锁定题目');
  const covered = coveredFactIdsForRoom(room);
  const publicHistory: HintGenerationRequest['publicHistory'] = [];
  for (const event of room.timeline) {
    if (event.type !== 'answer') continue;
    const effectiveAnswerType: AnswerType = room.decisions[event.questionId]?.answerType ?? event.answerType;
    if (!['yes', 'no', 'both', 'irrelevant', 'unknown'].includes(effectiveAnswerType)) continue;
    const source = room.timeline.find((item) => item.type === 'question' && item.questionId === event.questionId);
    if (source?.type !== 'question') continue;
    const answerText = effectiveAnswerType === event.answerType ? event.text : ANSWER_TEXT[effectiveAnswerType];
    publicHistory.push({
      questionId: event.questionId,
      number: source.number,
      question: source.text,
      answer: answerText,
      answerType: effectiveAnswerType,
    });
  }
  const previousHints = room.timeline
    .filter((event) => event.type === 'hint')
    .map((event) => ({
      level: event.level,
      text: event.text,
      ...(event.focusLabel ? { focusLabel: event.focusLabel } : {}),
    }));
  const fallback = pickSmartFallbackHint(room, level, focus);
  return {
    level,
    focus,
    story: {
      storyId: story.storyId,
      title: story.title,
      noodle: story.noodle,
      answer: story.answer,
    },
    factOptions: story.facts.map((fact) => ({
      factId: fact.factId,
      type: fact.type,
      statement: fact.statement,
      covered: covered.has(fact.factId),
    })),
    rubric: story.rubric.map((item) => ({
      id: item.id,
      kind: item.kind,
      core: item.core,
      reverse: item.reverse,
      label: rubricItemLabel(story, item),
    })),
    publicHistory,
    previousHints,
    fallbackHint: fallback.text,
  };
}
