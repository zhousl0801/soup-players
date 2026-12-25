import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { adjudicate, AdjudicationConflict } from '../src/server/ai/adjudicator';
import { buildUnderstandRequest } from '../src/server/ai/context';
import { STORIES } from '../src/server/content';
import { createHostFromEnv, HostError, HostScheduler, OpenAICompatibleHost, readSecretEnv, type HostAdapter, type QuestionUnderstanding } from '../src/server/host';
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

test('readSecretEnv 与 createHostFromEnv 支持 *_FILE 凭据文件并在缺失时显式报错', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'soup-secret-'));
  const secretFile = join(dir, 'ai_api_key');
  writeFileSync(secretFile, '  sk-test-secret-value\n', 'utf8');
  const prevKey = process.env.AI_API_KEY;
  const prevFile = process.env.AI_API_KEY_FILE;
  t.after(() => {
    if (prevKey === undefined) delete process.env.AI_API_KEY;
    else process.env.AI_API_KEY = prevKey;
    if (prevFile === undefined) delete process.env.AI_API_KEY_FILE;
    else process.env.AI_API_KEY_FILE = prevFile;
    rmSync(dir, { recursive: true, force: true });
  });

  delete process.env.AI_API_KEY;
  process.env.AI_API_KEY_FILE = secretFile;
  assert.equal(readSecretEnv('AI_API_KEY', 'AI_API_KEY_FILE'), 'sk-test-secret-value');
  const host = createHostFromEnv();
  assert.equal(host.mode, 'openai-compatible');
  host.scheduler.close();

  process.env.AI_API_KEY_FILE = join(dir, 'missing');
  assert.throws(() => readSecretEnv('AI_API_KEY', 'AI_API_KEY_FILE'), /无法读取凭据文件/);
});

test('开发与静态服务均拒绝访问 secrets/.env/data 等敏感路径', async (t) => {
  const { createApplication } = await import('../src/server/app');
  const dir = mkdtempSync(join(tmpdir(), 'soup-guard-'));
  const prevKey = process.env.AI_API_KEY;
  const prevFile = process.env.AI_API_KEY_FILE;
  delete process.env.AI_API_KEY;
  delete process.env.AI_API_KEY_FILE;
  const application = await createApplication({ clientMode: 'vite', databasePath: join(dir, 'test.sqlite') });
  await new Promise<void>((resolve) => application.httpServer.listen(0, '127.0.0.1', () => resolve()));
  const address = application.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await application.close();
    if (prevKey !== undefined) process.env.AI_API_KEY = prevKey;
    if (prevFile !== undefined) process.env.AI_API_KEY_FILE = prevFile;
    rmSync(dir, { recursive: true, force: true });
  });

  for (const path of ['/.env', '/.env.local', '/.git/config', '/secrets/ai_api_key', '/.secrets/ai_api_key', '/data/soup-players.sqlite', '/%2esecrets/ai_api_key']) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 404, `敏感路径应返回 404：${path}`);
  }

  // Verify Vite's own fs.deny runtime matcher independently blocks sensitive paths (not only Express guard)
  const { isFileServingAllowed, resolveConfig } = await import('vite');
  const resolved = await resolveConfig({ configFile: join(process.cwd(), 'vite.config.ts') }, 'serve');
  for (const rel of ['.env', '.env.local', '.git/config', 'secrets/example', '.secrets/example', 'data/example', 'backups/example']) {
    assert.equal(isFileServingAllowed(resolved, join(process.cwd(), rel)), false, `Vite fs.deny 应拒绝：${rel}`);
  }
  assert.equal(isFileServingAllowed(resolved, join(process.cwd(), 'index.html')), true, 'Vite 应允许正常静态入口');
});

test('OpenAICompatibleHost 对瞬时 ECONNRESET/503 自动重试成功，不重试 4xx/AbortError，并剥离 json 代码围栏', async (t) => {
  const adapter = new OpenAICompatibleHost({ apiKey: 'test-only', baseURL: 'http://model.test/v1', model: 'test-model', maxTokens: 100 });
  const req = {
    questionId: 'q-retry',
    question: '多年前有海难吗？',
    story: { storyId: story.storyId, title: story.title, noodle: story.noodle, bankVersion: story.bankVersion, schemaVersion: story.schemaVersion, promptVersion: story.promptVersion, modelPolicyVersion: story.modelPolicyVersion },
    factOptions: story.facts.map((fact) => ({ factId: fact.factId, type: fact.type, statement: fact.statement, patterns: fact.patterns })),
    history: [],
  };

  // 1. ECONNRESET retry then markdown-fenced JSON success
  let attempts = 0;
  const econnresetMock = t.mock.method(globalThis, 'fetch', async () => {
    attempts += 1;
    if (attempts === 1) {
      const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      throw new TypeError('fetch failed', { cause });
    }
    const fenced = `\`\`\`json\n${JSON.stringify(understanding())}\n\`\`\``;
    return new Response(JSON.stringify({ choices: [{ message: { content: fenced } }] }), { status: 200 });
  });
  const res1 = await adapter.understand(req);
  assert.equal(attempts, 2);
  assert.deepEqual(res1.candidateFactIds, ['ST-SEA.f01']);
  econnresetMock.mock.restore();

  // 2. HTTP 503 retry then success
  attempts = 0;
  const s503Mock = t.mock.method(globalThis, 'fetch', async () => {
    attempts += 1;
    if (attempts === 1) return new Response('unavailable', { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(understanding()) } }] }), { status: 200 });
  });
  const res2 = await adapter.understand(req);
  assert.equal(attempts, 2);
  assert.equal(res2.polarity, 'affirmative');
  s503Mock.mock.restore();

  // 3. HTTP 400 must NOT retry
  attempts = 0;
  const s400Mock = t.mock.method(globalThis, 'fetch', async () => {
    attempts += 1;
    return new Response('bad request', { status: 400 });
  });
  await assert.rejects(adapter.understand(req), (error: unknown) => error instanceof HostError && error.code === 'AI_UNAVAILABLE');
  assert.equal(attempts, 1);
  s400Mock.mock.restore();

  // 4. AbortError must NOT retry
  attempts = 0;
  const controller = new AbortController();
  const abortMock = t.mock.method(globalThis, 'fetch', async () => {
    attempts += 1;
    controller.abort();
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  });
  await assert.rejects(adapter.understand({ ...req, signal: controller.signal }));
  assert.equal(attempts, 1);
  abortMock.mock.restore();

  // 5. Budget = 1 with 503 must strictly stop at 1 upstream request (no retry amplification beyond budget)
  attempts = 0;
  const budgetMock = t.mock.method(globalThis, 'fetch', async () => {
    attempts += 1;
    return new Response('unavailable', { status: 503 });
  });
  const limitedScheduler = new HostScheduler(adapter, 1, 1, 5000);
  await assert.rejects(
    limitedScheduler.understand(req),
    (error: unknown) => error instanceof HostError && error.code === 'AI_UNAVAILABLE',
  );
  assert.equal(attempts, 1);
  assert.equal(limitedScheduler.remainingRequests, 0);
  limitedScheduler.close();
  budgetMock.mock.restore();

  // 6. Stream disconnect while reading response body retries and succeeds
  attempts = 0;
  const bodyMock = t.mock.method(globalThis, 'fetch', async () => {
    attempts += 1;
    if (attempts === 1) {
      return {
        ok: true,
        status: 200,
        text: async () => { throw new TypeError('terminated'); },
      } as unknown as Response;
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(understanding()) } }] }), { status: 200 });
  });
  const res6 = await adapter.understand(req);
  assert.equal(attempts, 2);
  assert.deepEqual(res6.candidateFactIds, ['ST-SEA.f01']);
  bodyMock.mock.restore();
});
