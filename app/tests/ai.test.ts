import assert from 'node:assert/strict';
import test from 'node:test';
import { adjudicate, AdjudicationConflict } from '../src/server/ai/adjudicator';
import { buildUnderstandRequest } from '../src/server/ai/context';
import { STORIES } from '../src/server/content';
import { HostError, HostScheduler, OpenAICompatibleHost, type HostAdapter, type QuestionUnderstanding } from '../src/server/host';
import { MemoryRoomRepository } from '../src/server/repository';
import { RoomService } from '../src/server/room-service';

const story = STORIES[0]!;
function understanding(patch: Partial<QuestionUnderstanding> = {}): QuestionUnderstanding {
  return {
    subQuestions: ['多年前有海难吗？'], candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative', compound: false,
    falsePremise: false, premises: [], uncertainty: 0.1, ...patch,
  };
}

test('事实裁决处理复合问题、错误前提、多事实和非法 factId', () => {
  assert.equal(adjudicate(story, 'q1', understanding(), []).answer.type, 'yes');
  assert.equal(adjudicate(story, 'q2', understanding({ compound: true, subQuestions: ['甲？', '乙？'] }), []).answer.type, 'split');
  assert.equal(adjudicate(story, 'q3', understanding({ falsePremise: true }), []).answer.type, 'premise');
  assert.equal(adjudicate(story, 'q4', understanding({ candidateFactIds: ['ST-SEA.f01', 'ST-SEA.f03'] }), []).answer.type, 'split');
  assert.equal(adjudicate(story, 'q5', understanding({ candidateFactIds: [] }), []).answer.type, 'unknown');
  assert.throws(() => adjudicate(story, 'q6', understanding({ candidateFactIds: ['not-a-fact'] }), []), AdjudicationConflict);
  assert.throws(() => adjudicate(story, 'q7', understanding({ candidateFactIds: ['ST-SEA.f01', 'not-a-fact'] }), []), AdjudicationConflict);
});

test('否定提问反转原回答，但与肯定提问不形成事实冲突', () => {
  const positive = adjudicate(story, 'positive', understanding(), []);
  const negative = adjudicate(story, 'negative', understanding({ polarity: 'negative' }), [positive.decision]);
  assert.equal(positive.answer.type, 'yes');
  assert.equal(negative.answer.type, 'no');
  assert.equal(negative.decision.normalizedAnswerType, 'yes');
  assert.doesNotThrow(() => adjudicate(story, 'positive-again', understanding(), [positive.decision, negative.decision]));
});

test('AI 超时与预算耗尽均显式失败，不生成自由答案', async () => {
  const pending: HostAdapter = {
    understand(request) {
      return new Promise((_, reject) => request.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    },
  };
  const timeout = new HostScheduler(pending, 1, 2, 20);
  const request = { questionId: 'q', question: '测试', story: { storyId: story.storyId, title: story.title, noodle: story.noodle, bankVersion: story.bankVersion, schemaVersion: story.schemaVersion, promptVersion: story.promptVersion, modelPolicyVersion: story.modelPolicyVersion }, factOptions: [], history: [] };
  await assert.rejects(timeout.understand(request), (error: unknown) => error instanceof HostError && error.code === 'AI_TIMEOUT');
  timeout.close();
  const budget = new HostScheduler({ understand: async () => understanding() }, 1, 0, 20);
  await assert.rejects(budget.understand(request), (error: unknown) => error instanceof HostError && error.code === 'AI_BUDGET_EXCEEDED');
  budget.close();
});

test('模型非法 JSON 被拒绝；外部请求白名单不含事实答案和匹配关键词', async (t) => {
  const adapter = new OpenAICompatibleHost({ apiKey: 'test-only', baseURL: 'http://model.test/v1', model: 'test-model', maxTokens: 100 });
  const invalid = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ choices: [{ message: { content: '{bad json' } }] }), { status: 200 }));
  await assert.rejects(adapter.understand({ factOptions: [], history: [], question: '测试', story: {} } as never), (error: unknown) => error instanceof HostError && error.code === 'AI_INVALID_OUTPUT');
  invalid.mock.restore();

  let requestBody: Record<string, unknown> = {};
  const valid = t.mock.method(globalThis, 'fetch', async (_url: string | URL | Request, init?: RequestInit) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(understanding()) } }] }), { status: 200 });
  });
  const request = {
    questionId: 'q', question: '有海难吗？',
    story: { storyId: story.storyId, title: story.title, noodle: story.noodle, bankVersion: story.bankVersion, schemaVersion: story.schemaVersion, promptVersion: story.promptVersion, modelPolicyVersion: story.modelPolicyVersion },
    factOptions: story.facts.map((fact) => ({ factId: fact.factId, type: fact.type, statement: fact.statement, patterns: fact.patterns })), history: [],
  };
  await adapter.understand(request);
  valid.mock.restore();
  const messages = requestBody.messages as Array<{ role: string; content: string }>;
  const user = JSON.parse(messages.find((message) => message.role === 'user')!.content) as { factOptions: Record<string, unknown>[] };
  for (const option of user.factOptions) assert.deepEqual(Object.keys(option).sort(), ['factId', 'statement', 'type']);
  assert.equal(JSON.stringify(user).includes('internalRubric'), false);
});

test('白名单上下文不包含讨论、假设或私人草案', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  const { player: guest } = await service.join(room.code, '访客', 'g');
  await service.nominate(host.id, 'n1', story.storyId);
  await service.nominate(guest.id, 'n2', story.storyId);
  await service.startVote(host.id, 'v1');
  await service.startGame(host.id, 'g1');
  await service.sendDiscussion(host.id, 'd1', '秘密讨论不得入模');
  await service.addClue(guest.id, 'c1', { kind: 'hypothesis', category: '其他', title: '秘密假设不得入模' });
  await service.saveDraft(guest.id, 's1', { event: '秘密草案不得入模', people: '', motive: '', twist: '' });
  const asked = await service.askQuestion(host.id, 'q1', '多年前有海难吗？');
  const dto = buildUnderstandRequest(room, asked.questionId);
  const serialized = JSON.stringify(dto);
  assert.equal(serialized.includes('秘密讨论不得入模'), false);
  assert.equal(serialized.includes('秘密假设不得入模'), false);
  assert.equal(serialized.includes('秘密草案不得入模'), false);
  assert.equal(dto.factOptions.some((fact) => 'answer' in fact), false);
});
