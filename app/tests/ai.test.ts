import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { adjudicate, AdjudicationConflict, type DecisionRecord } from '../src/server/ai/adjudicator';
import { buildHintRequest, buildUnderstandRequest } from '../src/server/ai/context';
import { STORIES } from '../src/server/content';
import { createHostFromEnv, HostError, HostScheduler, OpenAICompatibleHost, readSecretEnv, type HostAdapter, type QuestionUnderstanding } from '../src/server/host';
import { MemoryRoomRepository } from '../src/server/repository';
import { RoomService } from '../src/server/room-service';
import { rubricItemLabel } from '../src/server/scoring';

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

test('directAnswer 模式下多事实单问题直接回答不强制 split，并保留 coveredFactIds 与复核语义', () => {
  const multiFactYes = adjudicate(
    story,
    'qd1',
    understanding({
      directAnswer: 'yes',
      candidateFactIds: ['ST-SEA.f01', 'ST-SEA.f03'],
      compound: false,
      subQuestions: ['海难中是同伴喂了他吗？'],
    }),
    [],
  );
  assert.equal(multiFactYes.answer.type, 'yes');
  assert.equal(multiFactYes.answer.text, '是。');
  assert.deepEqual(multiFactYes.decision.coveredFactIds, ['ST-SEA.f01', 'ST-SEA.f03']);
  assert.equal(multiFactYes.decision.factId, null);

  const noFactNo = adjudicate(
    story,
    'qd2',
    understanding({ directAnswer: 'no', candidateFactIds: [] }),
    [multiFactYes.decision],
  );
  assert.equal(noFactNo.answer.type, 'no');
  assert.deepEqual(noFactNo.decision.coveredFactIds, []);

  assert.equal(adjudicate(story, 'qd3', understanding({ directAnswer: 'irrelevant', candidateFactIds: [] }), []).answer.type, 'irrelevant');
  assert.equal(adjudicate(story, 'qd4', understanding({ directAnswer: 'both', candidateFactIds: ['ST-SEA.f01'] }), []).answer.type, 'both');
  assert.equal(adjudicate(story, 'qd5', understanding({ directAnswer: 'split', candidateFactIds: ['ST-SEA.f01'] }), []).answer.type, 'split');
  assert.equal(adjudicate(story, 'qd6', understanding({ directAnswer: 'premise', candidateFactIds: ['ST-SEA.f01'] }), []).answer.type, 'premise');
  assert.deepEqual(adjudicate(story, 'qd7', understanding({ directAnswer: 'split', candidateFactIds: ['ST-SEA.f01'] }), []).decision.coveredFactIds, []);

  assert.throws(
    () => adjudicate(story, 'qd-bad', understanding({ directAnswer: 'yes', candidateFactIds: ['ST-SEA.f01', 'fake-fact'] }), []),
    AdjudicationConflict,
  );

  // 非 directAnswer 的历史相反记录在非复核模式下触发冲突，复核模式下允许重新裁决
  const deterministicOpposite: DecisionRecord = adjudicate(
    story,
    'det-opp',
    understanding({ candidateFactIds: ['ST-SEA.f01'], polarity: 'negative' }),
    [],
  ).decision;
  deterministicOpposite.normalizedAnswerType = 'no';
  assert.throws(
    () => adjudicate(story, 'qd-conflict', understanding({ directAnswer: 'yes', candidateFactIds: ['ST-SEA.f01'] }), [deterministicOpposite]),
    AdjudicationConflict,
  );
  const reviewed = adjudicate(
    story,
    'qd-conflict',
    understanding({ directAnswer: 'yes', candidateFactIds: ['ST-SEA.f01'] }),
    [deterministicOpposite],
    { reviewMode: true },
  );
  assert.equal(reviewed.answer.type, 'yes');
});

test('buildUnderstandRequest 传入 truth、排除自身并感知修正后的公开历史；OpenAICompatibleHost 透传 storyTruth 与 reviewMode', async (t) => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  await service.join(room.code, '访客', 'g');
  await service.startGame(host.id, 'sg-truth', story.storyId);
  const q1 = await service.askQuestion(host.id, 'q1', '他们吃的是骨灰吗？');
  const q1Decision = adjudicate(story, q1.questionId, understanding({ directAnswer: 'split', candidateFactIds: ['ST-SEA.f01'] }), []);
  await service.completeQuestion(room.code, q1.questionId, q1Decision);
  await service.beginChallenge(host.id, 'ch-1', q1.questionId);
  const q1Corrected = adjudicate(story, q1.questionId, understanding({ directAnswer: 'no', candidateFactIds: [] }), [], { reviewMode: true });
  await service.completeChallenge(room.code, q1.questionId, q1Corrected);
  const q2 = await service.askQuestion(host.id, 'q2', '过去发生海难了吗？');

  const reviewDto = buildUnderstandRequest(room, q1.questionId);
  assert.equal(reviewDto.truth, story.answer);
  assert.equal(reviewDto.history.some((item) => item.questionId === q1.questionId), false);
  assert.equal(reviewDto.factOptions.some((fact) => 'answer' in fact), false);

  const followUpDto = buildUnderstandRequest(room, q2.questionId);
  assert.deepEqual(followUpDto.history, [{ questionId: q1.questionId, question: '他们吃的是骨灰吗？', answer: '不是。' }]);

  const adapter = new OpenAICompatibleHost({ apiKey: 'test-only', baseURL: 'http://model.test/v1', model: 'test-model', maxTokens: 200 });
  let capturedUser: Record<string, unknown> = {};
  const mock = t.mock.method(globalThis, 'fetch', async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    capturedUser = JSON.parse(body.messages.find((message) => message.role === 'user')!.content) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(understanding({ directAnswer: 'yes' })) } }],
    }), { status: 200 });
  });
  const parsed = await adapter.understand({ ...reviewDto, reviewMode: true });
  mock.mock.restore();
  assert.equal(parsed.directAnswer, 'yes');
  assert.equal(capturedUser.storyTruth, story.answer);
  assert.equal(capturedUser.reviewMode, true);
  assert.equal(JSON.stringify(capturedUser).includes('internalRubric'), false);
  for (const option of capturedUser.factOptions as Record<string, unknown>[]) {
    assert.deepEqual(Object.keys(option).sort(), ['factId', 'statement', 'type']);
  }
});

test('OpenAICompatibleHost.evaluateSubmissions 正常解析并过滤非法 matchedId 与未知玩家', async (t) => {
  const adapter = new OpenAICompatibleHost({ apiKey: 'test-only', baseURL: 'http://model.test/v1', model: 'test-model', maxTokens: 200 });
  const evalRequest = {
    story: { storyId: story.storyId, title: story.title, noodle: story.noodle, answer: story.answer },
    rubric: story.rubric.map((item) => ({
      id: item.id,
      kind: item.kind,
      core: item.core,
      reverse: item.reverse,
      weight: item.weight,
      keys: [...item.keys],
      label: rubricItemLabel(story, item),
    })),
    submissions: [
      { playerId: 'p1', draft: { event: '船只失事，误食朋友躯体，口味不同后自责', people: '男子与伙伴', motive: '自责', twist: '吃的是朋友的肉' } },
    ],
  };

  const validMock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          evaluations: [
            { playerId: 'p1', matchedIds: ['F1', 'F1', 'BAD_ID', 'C1', 'R1'], feedback: '准确还原了海难、误食与自责。' },
            { playerId: 'unknown-player', matchedIds: ['F2'], feedback: '应被过滤' },
          ],
        }),
      },
    }],
  }), { status: 200 }));
  const evaluated = await adapter.evaluateSubmissions(evalRequest);
  validMock.mock.restore();
  assert.deepEqual(Object.keys(evaluated), ['p1']);
  assert.deepEqual(evaluated.p1, { matchedIds: ['F1', 'C1', 'R1'], feedback: '准确还原了海难、误食与自责。' });

  const invalidMock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ wrong: true }) } }],
  }), { status: 200 }));
  await assert.rejects(
    adapter.evaluateSubmissions(evalRequest),
    (error: unknown) => error instanceof HostError && error.code === 'AI_INVALID_OUTPUT',
  );
  invalidMock.mock.restore();

  const demoScheduler = new HostScheduler({ understand: async () => understanding() }, 1, 5, 500);
  assert.equal(await demoScheduler.evaluateSubmissions(evalRequest), null);
  assert.equal(demoScheduler.remainingRequests, 5, '未实现语义评分时不应消耗请求预算');
  demoScheduler.close();
});

test('directAnswer 同命题矛盾触发冲突，不同问题不误报，两条路径均统一遵循 reviewMode', () => {
  const first = adjudicate(
    story,
    'd-same-1',
    understanding({
      directAnswer: 'yes',
      candidateFactIds: ['ST-SEA.f01'],
      polarity: 'affirmative',
      subQuestions: ['他多年前经历过海难吗？'],
    }),
    [],
  );
  // 同一命题 + 相同 factId + 相反 directAnswer 应抛冲突
  assert.throws(
    () => adjudicate(
      story,
      'd-same-2',
      understanding({
        directAnswer: 'no',
        candidateFactIds: ['ST-SEA.f01'],
        polarity: 'affirmative',
        subQuestions: ['他多年前经历过海难吗？'],
      }),
      [first.decision],
    ),
    AdjudicationConflict,
  );
  // 不同命题仅关联同一事实不应误报冲突
  const differentQ = adjudicate(
    story,
    'd-diff-2',
    understanding({
      directAnswer: 'no',
      candidateFactIds: ['ST-SEA.f01'],
      polarity: 'affirmative',
      subQuestions: ['他是坐飞机遇险的吗？'],
    }),
    [first.decision],
  );
  assert.equal(differentQ.answer.type, 'no');

  // 空 subQuestions 不应误判为同一命题导致假冲突
  const emptyFirst = adjudicate(
    story,
    'd-empty-1',
    understanding({ directAnswer: 'yes', candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative', subQuestions: [] }),
    [],
  );
  const emptySecond = adjudicate(
    story,
    'd-empty-2',
    understanding({ directAnswer: 'no', candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative', subQuestions: [] }),
    [emptyFirst.decision],
  );
  assert.equal(emptySecond.answer.type, 'no');

  // reviewMode=true 在 directAnswer 与旧确定性路径下均豁免冲突
  const reviewedDirect = adjudicate(
    story,
    'd-same-2',
    understanding({
      directAnswer: 'no',
      candidateFactIds: ['ST-SEA.f01'],
      polarity: 'affirmative',
      subQuestions: ['他多年前经历过海难吗？'],
    }),
    [first.decision],
    { reviewMode: true },
  );
  assert.equal(reviewedDirect.answer.type, 'no');

  const legacyOpp: DecisionRecord = { ...first.decision, normalizedAnswerType: 'no' };
  const reviewedLegacy = adjudicate(
    story,
    'legacy-rev',
    understanding({ candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative' }),
    [legacyOpp],
    { reviewMode: true },
  );
  assert.equal(reviewedLegacy.answer.type, 'yes');
});

test('HostScheduler 排队等待计入整体截止时间，超时不消耗请求预算', async () => {
  let releaseFirst!: () => void;
  let markFirstStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { markFirstStarted = resolve; });
  const scheduler = new HostScheduler({
    understand: async () => {
      markFirstStarted();
      await new Promise<void>((done) => { releaseFirst = done; });
      return understanding();
    },
    evaluateSubmissions: async () => ({}),
  }, 1, 5, 60);
  const evalReq = {
    story: { storyId: story.storyId, title: story.title, noodle: story.noodle, answer: story.answer },
    rubric: story.rubric.map((item) => ({ ...item, label: rubricItemLabel(story, item) })),
    submissions: [{ playerId: 'p1', draft: { event: '海难', people: '', motive: '', twist: '' } }],
  };
  const firstPromise = scheduler.understand({
    questionId: 'hold-1',
    question: '占位',
    story: {
      storyId: story.storyId, title: story.title, noodle: story.noodle,
      bankVersion: story.bankVersion, schemaVersion: story.schemaVersion,
      promptVersion: story.promptVersion, modelPolicyVersion: story.modelPolicyVersion,
    },
    factOptions: [],
    history: [],
  });
  await firstStarted;
  await assert.rejects(
    scheduler.evaluateSubmissions(evalReq),
    (error: unknown) => error instanceof HostError && error.code === 'AI_TIMEOUT',
  );
  assert.equal(scheduler.remainingRequests, 4, '排队超时不应扣减额外请求预算');
  releaseFirst();
  await firstPromise.catch(() => undefined);
  scheduler.close();
});

test('AI 动态提示严格遵守白名单、映射真实 #Qn 锚点并拦截照抄汤底与重复提示', async (t) => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-hint');
  const { player: guest } = await service.join(room.code, '访客', 'g-hint');
  await service.startGame(host.id, 'sg-hint', story.storyId);
  await service.sendDiscussion(host.id, 'd-secret', '讨论区机密词不应入模');
  await service.addClue(guest.id, 'h-secret', { kind: 'hypothesis', category: '其他', title: '假设区机密词不应入模' });
  await service.saveDraft(guest.id, 'draft-secret', { event: '私人草案机密词不应入模', people: '', motive: '', twist: '' });

  const q1 = await service.askQuestion(host.id, 'q-hint-1', '多年前有海难吗？');
  await service.completeQuestion(room.code, q1.questionId, adjudicate(story, q1.questionId, understanding(), []));

  const hintReq = buildHintRequest(room, 2, 'people');
  const serialized = JSON.stringify(hintReq);
  assert.equal(serialized.includes('讨论区机密词不应入模'), false);
  assert.equal(serialized.includes('假设区机密词不应入模'), false);
  assert.equal(serialized.includes('私人草案机密词不应入模'), false);
  assert.equal(hintReq.factOptions.find((item) => item.factId === 'ST-SEA.f01')?.covered, true);
  assert.equal(hintReq.publicHistory.length, 1);
  assert.equal(hintReq.publicHistory[0]?.number, 1);

  const adapter = new OpenAICompatibleHost({ apiKey: 'test-only', baseURL: 'http://model.test/v1', model: 'test-model', maxTokens: 400 });

  // 1. 合法生成 + 真实 #Q1 映射
  const okMock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          text: '既然已经确认了 #Q1 的背景，可以追问当时陪在他身边的同行者发生了什么。',
          focusLabel: '人物关系',
          refQuestionNumber: 1,
        }),
      },
    }],
  }), { status: 200 }));
  const generated = await adapter.generateHint(hintReq);
  okMock.mock.restore();
  assert.equal(generated.source, 'ai');
  assert.equal(generated.focusLabel, '人物关系');
  assert.equal(generated.refQuestionId, q1.questionId);
  assert.equal(generated.refQuestionNumber, 1);

  // 2. 伪造不存在的 #Q99 时静默丢弃引用但保留有效提示
  const fakeRefMock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          text: '不妨对比一下这次在餐厅里尝到的味道和记忆中是否一致。',
          focusLabel: '味道差异',
          refQuestionNumber: 99,
        }),
      },
    }],
  }), { status: 200 }));
  const cleaned = await adapter.generateHint(hintReq);
  fakeRefMock.mock.restore();
  assert.equal(cleaned.refQuestionId, undefined);
  assert.equal(cleaned.refQuestionNumber, undefined);

  // 3. 直接照抄汤底长原文片段被防剧透护栏拦截
  const spoilerMock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          text: '真相是同伴受伤濒死割下自己的肉喂给他谎称那是海龟肉，所以他自杀了。',
          focusLabel: '剧透测试',
          refQuestionNumber: null,
        }),
      },
    }],
  }), { status: 200 }));
  await assert.rejects(
    adapter.generateHint(hintReq),
    (error: unknown) => error instanceof HostError && error.code === 'AI_INVALID_OUTPUT',
  );
  spoilerMock.mock.restore();
});

test('OpenAICompatibleHost.evaluateSubmissions 支持新协议三档 itemGrades 与错答扣分', async (t) => {
  const adapter = new OpenAICompatibleHost({ apiKey: 'test-only', baseURL: 'http://model.test/v1', model: 'test-model', maxTokens: 600 });
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          evaluations: [{
            playerId: 'p1',
            itemGrades: [
              { id: 'F1', status: 'full' },
              { id: 'F2', status: 'partial' },
              { id: 'C1', status: 'miss' },
              { id: 'INVALID_ID', status: 'full' },
            ],
            contradictionPenalty: 15,
            contradictionNote: '额外押宝了餐厅投毒的冲突假设',
            feedback: '抓住了海难背景，但夹带了互相冲突的猜想。',
          }],
        }),
      },
    }],
  }), { status: 200 }));

  const evaluated = await adapter.evaluateSubmissions({
    story: { storyId: story.storyId, title: story.title, noodle: story.noodle, answer: story.answer },
    rubric: story.rubric.map((item) => ({ ...item, label: rubricItemLabel(story, item) })),
    submissions: [{ playerId: 'p1', draft: { event: '海难和投毒', people: '', motive: '', twist: '' } }],
  });
  mock.mock.restore();

  assert.deepEqual(evaluated.p1?.matchedIds, ['F1']);
  assert.deepEqual(evaluated.p1?.itemStatuses, { F1: 'full', F2: 'partial', C1: 'miss' });
  assert.equal(evaluated.p1?.contradictionPenalty, 15);
  assert.equal(evaluated.p1?.contradictionNote, '额外押宝了餐厅投毒的冲突假设');
  assert.equal(evaluated.p1?.feedback, '抓住了海难背景，但夹带了互相冲突的猜想。');
});
