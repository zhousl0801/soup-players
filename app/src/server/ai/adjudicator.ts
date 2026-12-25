import type { AnswerType } from '../../shared/contracts.js';
import type { StoryDefinition } from '../content.js';
import type { HostAnswer, QuestionUnderstanding } from '../host.js';

export interface DecisionRecord {
  questionId: string;
  understanding: QuestionUnderstanding;
  factId: string | null;
  answerType: AnswerType;
  normalizedAnswerType?: AnswerType;
  trace: string[];
  versions: {
    bankVersion: string;
    schemaVersion: string;
    promptVersion: string;
    modelPolicyVersion: string;
  };
}

export class AdjudicationConflict extends Error {
  constructor(message = '公开回答之间出现未消解冲突') {
    super(message);
  }
}

const answerText: Record<string, string> = {
  yes: '是。',
  no: '不是。',
  both: '是也不是。',
  irrelevant: '无关。',
};

export function adjudicate(
  story: StoryDefinition,
  questionId: string,
  understanding: QuestionUnderstanding,
  history: DecisionRecord[],
): { answer: HostAnswer; decision: DecisionRecord } {
  const versions = {
    bankVersion: story.bankVersion,
    schemaVersion: story.schemaVersion,
    promptVersion: story.promptVersion,
    modelPolicyVersion: story.modelPolicyVersion,
  };
  const base = { questionId, understanding, versions };
  if (understanding.compound && understanding.subQuestions.length !== 1) {
    return {
      answer: { type: 'split', text: '请拆开问：一次只确认一个事实。' },
      decision: { ...base, factId: null, answerType: 'split', trace: ['compound-split'] },
    };
  }
  if (understanding.falsePremise) {
    return {
      answer: { type: 'premise', text: '前提需要修正：当前问题包含了与已知事实冲突的设定。' },
      decision: { ...base, factId: null, answerType: 'premise', trace: ['false-premise-rejected'] },
    };
  }
  if (understanding.polarity === 'unclear') {
    return {
      answer: { type: 'unknown', text: '无法确定问题的提问方式，请换一种明确的问法。' },
      decision: { ...base, factId: null, answerType: 'unknown', trace: ['unclear-polarity'] },
    };
  }
  const validIds = new Set(story.facts.map((fact) => fact.factId));
  const validCandidates = [...new Set(understanding.candidateFactIds.filter((id) => validIds.has(id)))];
  const rejectedCount = understanding.candidateFactIds.length - validCandidates.length;
  if (rejectedCount > 0) {
    throw new AdjudicationConflict('理解结果包含非法 factId');
  }
  if (!validCandidates.length) {
    return {
      answer: { type: 'unknown', text: '无法确定。' },
      decision: { ...base, factId: null, answerType: 'unknown', trace: ['no-evidence', `invalid-candidates:${rejectedCount}`] },
    };
  }
  if (validCandidates.length > 1) {
    return {
      answer: { type: 'split', text: '请拆开问：这个问题同时涉及多个事实。' },
      decision: { ...base, factId: null, answerType: 'split', trace: ['multiple-facts-split'] },
    };
  }
  const factId = validCandidates[0] as string;
  const fact = story.facts.find((item) => item.factId === factId);
  if (!fact) throw new AdjudicationConflict('候选事实不存在');
  const conflict = history.find((record) => record.factId === factId && (record.normalizedAnswerType ?? record.answerType) !== fact.answer);
  if (conflict) throw new AdjudicationConflict();
  const answerType = understanding.polarity === 'negative' && fact.answer === 'yes'
    ? 'no'
    : understanding.polarity === 'negative' && fact.answer === 'no'
      ? 'yes'
      : fact.answer;
  return {
    answer: { type: answerType, text: answerText[answerType] as string },
    decision: {
      ...base,
      factId,
      answerType,
      normalizedAnswerType: fact.answer,
      trace: ['validated-fact', `polarity:${understanding.polarity}`, `invalid-candidates:${rejectedCount}`],
    },
  };
}
