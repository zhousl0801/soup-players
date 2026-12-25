import { assertDomain, type RoomInternal } from '../types.js';
import type { UnderstandRequest } from '../host.js';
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
