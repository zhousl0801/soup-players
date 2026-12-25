import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import type { Ack, JoinResult, RoomSnapshot } from '../src/shared/contracts';

function waitConnect(socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('客户端连接超时')), 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function ack<T>(socket: Socket, event: string, payload: unknown = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit(event, payload, (error: Error | null, response: Ack<T>) => {
      if (error) reject(error);
      else if (!response?.ok) {
        const failure = new Error(response && !response.ok ? response.error.message : '无响应') as Error & { code?: string };
        if (response && !response.ok) failure.code = response.error.code;
        reject(failure);
      } else resolve(response.data as T);
    });
  });
}

async function waitHealth(port: number): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('测试服务启动超时');
}

test('两个真实 Socket.IO 客户端完成主链路，并通过令牌恢复身份', async (t) => {
  const port = 34000 + Math.floor(Math.random() * 1000);
  const directory = mkdtempSync(join(tmpdir(), 'soup-socket-'));
  let child: ChildProcess | undefined;
  let host: Socket | undefined;
  let guest: Socket | undefined;
  let resumed: Socket | undefined;
  t.after(async () => {
    host?.disconnect();
    guest?.disconnect();
    resumed?.disconnect();
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    rmSync(directory, { recursive: true, force: true });
  });
  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/server/index.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), NODE_ENV: 'production', ACCESS_CODE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitHealth(port);
  const url = `http://127.0.0.1:${port}`;
  host = io(url, { transports: ['websocket'] });
  guest = io(url, { transports: ['websocket'] });
  await Promise.all([waitConnect(host), waitConnect(guest)]);

  const created = await ack<JoinResult>(host, 'room:create', { nickname: '主机', commandId: 'c1' });
  const joined = await ack<JoinResult>(guest, 'room:join', { code: created.roomCode, nickname: '客机', commandId: 'j1' });
  assert.equal(joined.snapshot.players.length, 2);
  assert.equal(joined.snapshot.players[0]?.seat, 1);
  assert.equal(joined.snapshot.players[1]?.seat, 2);
  assert.equal(joined.snapshot.players.every((player) => player.ready), true);

  await ack(host, 'lobby:start-game', { storyId: 'ST-SEA', commandId: 'g1' });
  await ack(host, 'question:ask', { text: '多年前有海难吗？', commandId: 'q1' });
  await new Promise((resolve) => setTimeout(resolve, 180));
  await ack(host, 'submission:lock', {
    commandId: 's1',
    draft: {
      event: '多年前海难后吃了同伴的肉，如今味道不同',
      people: '男子和同伴',
      motive: '愧疚',
      twist: '人肉与味道不一样',
    },
  });
  await ack(guest, 'submission:skip', { commandId: 's2' });
  await ack(host, 'result:reveal', { commandId: 'r1' });

  const result = (await ack<JoinResult>(guest, 'room:resume', {
    code: joined.roomCode,
    token: joined.token,
    commandId: 'resume-result',
  })).snapshot;
  assert.equal(result.phase, 'result');
  assert.equal(result.result?.stage, 'scores');
  assert.equal(result.result?.winnerIds?.length, 1);
  assert.equal(result.roomScores[created.playerId], 1);
  assert.equal(JSON.stringify(result).includes('internalRubric'), false);

  const oldPlayerId = created.playerId;
  host.disconnect();
  resumed = io(url, { transports: ['websocket'] });
  await waitConnect(resumed);
  const restored = await ack<JoinResult>(resumed, 'room:resume', {
    code: created.roomCode,
    token: created.token,
    commandId: 'resume-1',
  });
  assert.equal(restored.playerId, oldPlayerId);
  assert.equal(restored.snapshot.phase, 'result');
  assert.equal(restored.snapshot.roomScores[oldPlayerId], 1);
});

test('同一 Socket 建房或恢复后禁止再次 room:create / room:join，且不会产生双在线玩家', async (t) => {
  const port = 34000 + Math.floor(Math.random() * 1000);
  const directory = mkdtempSync(join(tmpdir(), 'soup-socket-dup-'));
  let child: ChildProcess | undefined;
  let host: Socket | undefined;
  let guest: Socket | undefined;
  let resumed: Socket | undefined;
  t.after(async () => {
    host?.disconnect();
    guest?.disconnect();
    resumed?.disconnect();
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    rmSync(directory, { recursive: true, force: true });
  });
  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/server/index.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: directory, NODE_ENV: 'production', ACCESS_CODE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitHealth(port);
  const url = `http://127.0.0.1:${port}`;
  host = io(url, { transports: ['websocket'] });
  guest = io(url, { transports: ['websocket'] });
  await Promise.all([waitConnect(host), waitConnect(guest)]);

  const created = await ack<JoinResult>(host, 'room:create', { nickname: '房主' });
  await assert.rejects(
    ack(host, 'room:create', { nickname: '分身房主' }),
    (error: unknown) => (error as { code?: string })?.code === 'ALREADY_IN_ROOM',
  );
  await assert.rejects(
    ack(host, 'room:join', { code: created.roomCode, nickname: '分身访客' }),
    (error: unknown) => (error as { code?: string })?.code === 'ALREADY_IN_ROOM',
  );

  const joined = await ack<JoinResult>(guest, 'room:join', { code: created.roomCode, nickname: '访客' });
  assert.equal(joined.snapshot.players.length, 2);

  // 同连接同玩家幂等恢复成功，不同玩家恢复被拒绝
  const idempotent = await ack<JoinResult>(host, 'room:resume', { code: created.roomCode, token: created.token });
  assert.equal(idempotent.playerId, created.playerId);
  await assert.rejects(
    ack(host, 'room:resume', { code: created.roomCode, token: joined.token }),
    (error: unknown) => (error as { code?: string })?.code === 'ALREADY_IN_ROOM',
  );

  // 断连后房主正常离线；新连接恢复后再调 join/create 依然被拒
  host.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const afterDisconnect = await ack<JoinResult>(guest, 'room:resume', { code: created.roomCode, token: joined.token });
  assert.equal(afterDisconnect.snapshot.players.find((player) => player.id === created.playerId)?.online, false);

  resumed = io(url, { transports: ['websocket'] });
  await waitConnect(resumed);
  const restored = await ack<JoinResult>(resumed, 'room:resume', { code: created.roomCode, token: created.token });
  assert.equal(restored.playerId, created.playerId);
  await assert.rejects(
    ack(resumed, 'room:join', { code: created.roomCode, nickname: '重复访客' }),
    (error: unknown) => (error as { code?: string })?.code === 'ALREADY_IN_ROOM',
  );
  await assert.rejects(
    ack(resumed, 'room:create', { nickname: '重复建房' }),
    (error: unknown) => (error as { code?: string })?.code === 'ALREADY_IN_ROOM',
  );
  const latest = await ack<JoinResult>(guest, 'room:resume', { code: created.roomCode, token: joined.token });
  assert.equal(latest.snapshot.players.length, 2);
  assert.equal(latest.snapshot.players.filter((player) => player.online).length, 2);
});

test('旧标签页在被新连接 room:resume 接管后，leave 与房间命令均被拒绝且不影响房主', async (t) => {
  const port = 34000 + Math.floor(Math.random() * 1000);
  const directory = mkdtempSync(join(tmpdir(), 'soup-socket-super-'));
  let child: ChildProcess | undefined;
  let hostOld: Socket | undefined;
  let guest: Socket | undefined;
  let hostNew: Socket | undefined;
  t.after(async () => {
    hostOld?.disconnect();
    guest?.disconnect();
    hostNew?.disconnect();
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    rmSync(directory, { recursive: true, force: true });
  });
  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/server/index.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: directory, NODE_ENV: 'production', ACCESS_CODE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitHealth(port);
  const url = `http://127.0.0.1:${port}`;
  hostOld = io(url, { transports: ['websocket'] });
  guest = io(url, { transports: ['websocket'] });
  hostNew = io(url, { transports: ['websocket'] });
  await Promise.all([waitConnect(hostOld), waitConnect(guest), waitConnect(hostNew)]);

  const created = await ack<JoinResult>(hostOld, 'room:create', { nickname: '房主A' });
  const joined = await ack<JoinResult>(guest, 'room:join', { code: created.roomCode, nickname: '访客B' });
  assert.equal(joined.snapshot.players.length, 2);

  // 标签页 C 在 A 未断开时用房主 token 接管
  const takenOver = await ack<JoinResult>(hostNew, 'room:resume', { code: created.roomCode, token: created.token });
  assert.equal(takenOver.playerId, created.playerId);

  // 旧标签页 A 再尝试离房和提名均被拒绝
  await assert.rejects(
    ack(hostOld, 'room:leave', {}),
    (error: unknown) => ['NOT_IN_ROOM', 'SESSION_SUPERSEDED'].includes((error as { code?: string })?.code ?? ''),
  );
  await assert.rejects(
    ack(hostOld, 'lobby:nominate', { storyId: 'ST-SEA' }),
    (error: unknown) => ['NOT_IN_ROOM', 'SESSION_SUPERSEDED'].includes((error as { code?: string })?.code ?? ''),
  );

  // 房主 A 未被移除且房主未转移给访客 B，新标签页 C 仍可正常操作
  await ack(hostNew, 'lobby:nominate', { storyId: 'ST-LAMP' });
  const check = await ack<JoinResult>(guest, 'room:resume', { code: created.roomCode, token: joined.token });
  assert.equal(check.snapshot.players.length, 2);
  assert.equal(check.snapshot.players.find((player) => player.id === created.playerId)?.isHost, true);
  assert.equal(check.snapshot.players.find((player) => player.id === created.playerId)?.online, true);
  assert.equal(check.snapshot.players.find((player) => player.id === joined.playerId)?.isHost, false);
  assert.deepEqual(check.snapshot.candidates.map((candidate) => candidate.storyId), ['ST-LAMP']);

  // 旧连接断连不应让新连接掉线
  hostOld.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 120));
  const afterOldDisconnect = await ack<JoinResult>(guest, 'room:resume', { code: created.roomCode, token: joined.token });
  assert.equal(afterOldDisconnect.snapshot.players.find((player) => player.id === created.playerId)?.online, true);

  // 解散后持有者仍可正常 room:leave 解绑
  await ack(hostNew, 'room:dissolve', {});
  await ack(hostNew, 'room:leave', {});
  await ack(guest, 'room:leave', {});
});

test('openai-compatible 模式下异步复核可修正旧回答，语义评分可生效并在异常时降级本地评分', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-socket-ai-'));
  const prevKey = process.env.AI_API_KEY;
  const prevFile = process.env.AI_API_KEY_FILE;
  const prevBase = process.env.AI_BASE_URL;
  const prevAccess = process.env.ACCESS_CODE;
  process.env.AI_API_KEY = 'test-only-key';
  delete process.env.AI_API_KEY_FILE;
  process.env.AI_BASE_URL = 'http://model.test/v1';
  process.env.ACCESS_CODE = '';

  let evalShouldFail = false;
  let capturedReviewMode = false;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target.startsWith('http://model.test/')) {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
      const sys = body.messages.find((message) => message.role === 'system')?.content ?? '';
      const user = JSON.parse(body.messages.find((message) => message.role === 'user')?.content ?? '{}') as { reviewMode?: boolean };
      if (sys.includes('海龟汤评分裁判')) {
        if (evalShouldFail) return new Response('boom', { status: 500 });
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                evaluations: [
                  { playerId: hostPlayerId, matchedIds: ['F1', 'F2', 'C1', 'R1', 'F3'], feedback: '语义改写完整命中核心要点。' },
                ],
              }),
            },
          }],
        }), { status: 200 });
      }
      capturedReviewMode = Boolean(user.reviewMode);
      const directAnswer = user.reviewMode ? 'yes' : 'split';
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              directAnswer,
              subQuestions: ['海难中同伴喂了他吗？'],
              candidateFactIds: ['ST-SEA.f01'],
              polarity: 'affirmative',
              compound: false,
              falsePremise: false,
              premises: [],
              uncertainty: 0.1,
            }),
          },
        }],
      }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${target}`);
  });

  const { createApplication } = await import('../src/server/app');
  const application = await createApplication({ clientMode: 'none', databasePath: join(directory, 'ai.sqlite') });
  await new Promise<void>((resolve) => application.httpServer.listen(0, '127.0.0.1', () => resolve()));
  const address = application.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  let host: Socket | undefined;
  let guest: Socket | undefined;
  let hostPlayerId = '';
  t.after(async () => {
    host?.disconnect();
    guest?.disconnect();
    await application.close();
    fetchMock.mock.restore();
    if (prevKey === undefined) delete process.env.AI_API_KEY; else process.env.AI_API_KEY = prevKey;
    if (prevFile === undefined) delete process.env.AI_API_KEY_FILE; else process.env.AI_API_KEY_FILE = prevFile;
    if (prevBase === undefined) delete process.env.AI_BASE_URL; else process.env.AI_BASE_URL = prevBase;
    if (prevAccess === undefined) delete process.env.ACCESS_CODE; else process.env.ACCESS_CODE = prevAccess;
    rmSync(directory, { recursive: true, force: true });
  });

  host = io(url, { transports: ['websocket'] });
  guest = io(url, { transports: ['websocket'] });
  await Promise.all([waitConnect(host), waitConnect(guest)]);

  const waitSnapshot = (predicate: (snapshot: RoomSnapshot) => boolean) => new Promise<RoomSnapshot>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待房间快照超时')), 4000);
    const handler = (snapshot: RoomSnapshot) => {
      if (predicate(snapshot)) {
        clearTimeout(timer);
        host!.off('room:snapshot', handler);
        resolve(snapshot);
      }
    };
    host!.on('room:snapshot', handler);
  });

  const created = await ack<JoinResult>(host, 'room:create', { nickname: 'AI房主' });
  hostPlayerId = created.playerId;
  await ack<JoinResult>(guest, 'room:join', { code: created.roomCode, nickname: 'AI访客' });
  assert.equal(created.snapshot.hostMode, 'openai-compatible');
  await ack(host, 'lobby:start-game', { storyId: 'ST-SEA' });

  // 1. 首次回答返回 split，发起复核后应带 reviewMode=true 并修正为 yes（旧回答不可变）
  const answeredPromise = waitSnapshot((snap) => snap.timeline.some((event) => event.type === 'answer'));
  await ack(host, 'question:ask', { text: '海难中同伴喂了他吗？' });
  const answeredSnap = await answeredPromise;
  const answerEvent = answeredSnap.timeline.find((event) => event.type === 'answer');
  assert.ok(answerEvent && answerEvent.type === 'answer');
  assert.equal(answerEvent.answerType, 'split');

  const correctedPromise = waitSnapshot((snap) => snap.timeline.some((event) => event.type === 'correction' && event.status === 'corrected'));
  await ack(host, 'answer:challenge', { questionId: answerEvent.questionId });
  const correctedSnap = await correctedPromise;
  assert.equal(capturedReviewMode, true);
  const unchangedAnswer = correctedSnap.timeline.find((event) => event.type === 'answer' && event.questionId === answerEvent.questionId);
  assert.ok(unchangedAnswer && unchangedAnswer.type === 'answer');
  assert.equal(unchangedAnswer.text, answerEvent.text);
  const correctedEvent = correctedSnap.timeline.find((event) => event.type === 'correction' && event.questionId === answerEvent.questionId);
  assert.ok(correctedEvent && correctedEvent.type === 'correction');
  assert.equal(correctedEvent.text, '复核修正：#Q1 更正为「是。」');

  // 2. 语义评分揭晓：同义改写获 100 分并附 feedback
  await ack(host, 'submission:lock', { draft: { event: '船只失事后误食朋友躯体，口味察觉差异', people: '主角', motive: '内心痛悔', twist: '并非龟肉' } });
  await ack(guest, 'submission:skip', {});
  await ack(host, 'result:reveal', {});
  const room1 = application.rooms.getRoom(created.roomCode)!;
  const hostRow1 = room1.result?.rows.find((row) => row.playerId === hostPlayerId);
  assert.equal(hostRow1?.contentScore, 100);
  assert.equal(hostRow1?.feedback, '语义改写完整命中核心要点。');
  assert.ok(hostRow1?.items.every((item) => Boolean(item.label)));

  // 3. 语义评分服务 500 故障时优雅降级防否定本地评分，不阻塞揭晓
  evalShouldFail = true;
  await ack(host, 'room:again', {});
  await ack(host, 'lobby:start-game', { storyId: 'ST-SEA' });
  await ack(host, 'submission:lock', { draft: { event: '他并未遭遇海难，没有同伴，也没吃过人肉，没发现味道不同，更没有愧疚。', people: '', motive: '', twist: '' } });
  await ack(guest, 'submission:skip', {});
  await ack(host, 'result:reveal', {});
  const room2 = application.rooms.getRoom(created.roomCode)!;
  const hostRow2 = room2.result?.rows.find((row) => row.playerId === hostPlayerId);
  assert.equal(hostRow2?.contentScore, 0);
  assert.equal(hostRow2?.feedback, undefined);
});

test('并发安全：语义评分中重交答案拒绝套用旧评分；复核在 60ms 定时器前换局不抛未捕获异常', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-socket-race-'));
  const prevKey = process.env.AI_API_KEY;
  const prevFile = process.env.AI_API_KEY_FILE;
  const prevBase = process.env.AI_BASE_URL;
  const prevAccess = process.env.ACCESS_CODE;
  process.env.AI_API_KEY = 'test-only-key';
  delete process.env.AI_API_KEY_FILE;
  process.env.AI_BASE_URL = 'http://race-model.test/v1';
  process.env.ACCESS_CODE = '';

  let releaseEval!: () => void;
  let evalEnteredResolve!: () => void;
  const evalEntered = new Promise<void>((resolve) => { evalEnteredResolve = resolve; });
  let evalCallCount = 0;

  const fetchMock = t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!target.startsWith('http://race-model.test/v1')) throw new Error(`unexpected fetch: ${target}`);
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    const userPayload = JSON.parse(body.messages.find((item) => item.role === 'user')!.content) as Record<string, unknown>;
    if ('submissions' in userPayload) {
      evalCallCount += 1;
      if (evalCallCount === 1) {
        evalEnteredResolve();
        await new Promise<void>((resolve) => { releaseEval = resolve; });
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                evaluations: [{ playerId: guestPlayerId, matchedIds: ['F1', 'F2', 'C1', 'R1', 'F3'], feedback: '旧满分评分' }],
              }),
            },
          }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              evaluations: [{ playerId: guestPlayerId, matchedIds: [], feedback: '未还原任何要点' }],
            }),
          },
        }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            directAnswer: 'yes',
            subQuestions: [String(userPayload.question ?? '')],
            candidateFactIds: ['ST-SEA.f01'],
            polarity: 'affirmative',
            compound: false,
            falsePremise: false,
            premises: [],
            uncertainty: 0.1,
          }),
        },
      }],
    }), { status: 200 });
  });

  const { createApplication } = await import('../src/server/app');
  const application = await createApplication({ clientMode: 'none', databasePath: join(directory, 'race.sqlite') });
  await new Promise<void>((resolve) => application.httpServer.listen(0, '127.0.0.1', () => resolve()));
  const address = application.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  let host: Socket | undefined;
  let guest: Socket | undefined;
  let guestPlayerId = '';
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);
  process.on('uncaughtException', onUncaught);

  t.after(async () => {
    process.off('uncaughtException', onUncaught);
    host?.disconnect();
    guest?.disconnect();
    await application.close();
    fetchMock.mock.restore();
    if (prevKey === undefined) delete process.env.AI_API_KEY; else process.env.AI_API_KEY = prevKey;
    if (prevFile === undefined) delete process.env.AI_API_KEY_FILE; else process.env.AI_API_KEY_FILE = prevFile;
    if (prevBase === undefined) delete process.env.AI_BASE_URL; else process.env.AI_BASE_URL = prevBase;
    if (prevAccess === undefined) delete process.env.ACCESS_CODE; else process.env.ACCESS_CODE = prevAccess;
    rmSync(directory, { recursive: true, force: true });
  });

  host = io(url, { transports: ['websocket'] });
  guest = io(url, { transports: ['websocket'] });
  await Promise.all([waitConnect(host), waitConnect(guest)]);

  const waitSnapshot = (predicate: (snapshot: RoomSnapshot) => boolean) => new Promise<RoomSnapshot>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待房间快照超时')), 4000);
    const handler = (snapshot: RoomSnapshot) => {
      if (predicate(snapshot)) {
        clearTimeout(timer);
        host!.off('room:snapshot', handler);
        resolve(snapshot);
      }
    };
    host!.on('room:snapshot', handler);
  });

  const created = await ack<JoinResult>(host, 'room:create', { nickname: '竞态房主' });
  const joined = await ack<JoinResult>(guest, 'room:join', { code: created.roomCode, nickname: '竞态访客' });
  guestPlayerId = joined.playerId;
  await ack(host, 'lobby:start-game', { storyId: 'ST-SEA' });

  // P0-1: 语义评分中访客改交“完全不知道”，旧 100 分评分必须被拒绝
  await ack(host, 'submission:skip', {});
  await ack(guest, 'submission:lock', { draft: { event: '海难同伴人肉味道不同愧疚', people: '', motive: '', twist: '' } });
  const revealPromise = ack(host, 'result:reveal', {});
  await evalEntered;
  await ack(guest, 'submission:lock', { draft: { event: '完全不知道', people: '', motive: '', twist: '' } });
  releaseEval();
  await assert.rejects(
    revealPromise,
    (error: unknown) => (error as { code?: string })?.code === 'SUBMISSIONS_CHANGED',
  );
  assert.equal(application.rooms.getRoom(created.roomCode)?.phase, 'game');

  // 再次揭晓应准确使用新提交（0 分）
  await ack(host, 'result:reveal', {});
  const guestRow = application.rooms.getRoom(created.roomCode)?.result?.rows.find((row) => row.playerId === guestPlayerId);
  assert.equal(guestRow?.draft?.event, '完全不知道');
  assert.equal(guestRow?.score, 0);

  // P0-2: 复核发起后在 60ms 定时器触发前立刻揭晓+再来一局，不应产生未捕获异常
  await ack(host, 'room:again', {});
  await ack(host, 'lobby:start-game', { storyId: 'ST-SEA' });
  const answeredPromise = waitSnapshot((snap) => snap.timeline.some((event) => event.type === 'answer'));
  await ack(host, 'question:ask', { text: '过去发生过海难吗？' });
  const answeredSnap = await answeredPromise;
  const answerEvent = answeredSnap.timeline.find((event) => event.type === 'answer');
  assert.ok(answerEvent && answerEvent.type === 'answer');

  await ack(host, 'submission:skip', {});
  await ack(guest, 'submission:skip', {});
  await ack(host, 'answer:challenge', { questionId: answerEvent.questionId });
  await ack(host, 'result:reveal', {});
  await ack(host, 'room:again', {});
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(uncaught.length, 0);
  assert.equal(application.rooms.getRoom(created.roomCode)?.phase, 'lobby');
});
