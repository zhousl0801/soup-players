import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import type { Ack, JoinResult } from '../src/shared/contracts';

function waitConnect(socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('客户端连接超时')), 5000);
    socket.once('connect', () => { clearTimeout(timer); resolve(); });
    socket.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
  });
}
function ack<T>(socket: Socket, event: string, payload: unknown = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit(event, payload, (error: Error | null, response: Ack<T>) => {
      if (error) reject(error);
      else if (!response?.ok) reject(new Error(response && !response.ok ? response.error.message : '无响应'));
      else resolve(response.data as T);
    });
  });
}
async function waitHealth(port: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('测试服务启动超时');
}
async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
}

test('8 个真实客户端完成整局，第 9 人被拒，进程重启后结果恢复', { timeout: 30000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-eight-'));
  const port = 35000 + Math.floor(Math.random() * 1000);
  let child: ChildProcess | undefined;
  const clients: Socket[] = [];
  t.after(async () => {
    clients.forEach((client) => client.disconnect());
    await stop(child);
    rmSync(directory, { recursive: true, force: true });
  });
  const start = async () => {
    child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/server/index.ts'], {
      cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATA_DIR: directory, NODE_ENV: 'production', ACCESS_CODE: '', AI_API_KEY: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitHealth(port);
  };
  await start();
  const url = `http://127.0.0.1:${port}`;
  for (let index = 0; index < 8; index += 1) {
    const client = io(url, { transports: ['websocket'], reconnection: false });
    clients.push(client);
    await waitConnect(client);
  }
  const hostClient = clients[0]!;
  const created = await ack<JoinResult>(hostClient, 'room:create', { nickname: '玩家1', commandId: 'create' });
  const sessions = [created];
  for (let index = 1; index < 8; index += 1) {
    sessions.push(await ack<JoinResult>(clients[index]!, 'room:join', { code: created.roomCode, nickname: `玩家${index + 1}`, commandId: `join-${index}` }));
  }
  const ninth = io(url, { transports: ['websocket'], reconnection: false });
  clients.push(ninth);
  await waitConnect(ninth);
  await assert.rejects(ack(ninth, 'room:join', { code: created.roomCode, nickname: '第九人' }), /8 个席位/);
  assert.deepEqual(sessions[7]!.snapshot.players.map((player) => player.seat), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(new Set(sessions[7]!.snapshot.players.map((player) => player.color)).size, 8);
  assert.equal(sessions[7]!.snapshot.players.every((player) => player.ready), true);

  for (let index = 0; index < 8; index += 1) {
    await ack(clients[index]!, 'lobby:nominate', { storyId: 'ST-SEA', commandId: `nominate-${index}` });
  }
  await ack(hostClient, 'lobby:start-vote', { commandId: 'start-vote' });
  for (let index = 0; index < 8; index += 1) await ack(clients[index]!, 'lobby:vote', { storyId: 'ST-SEA', commandId: `vote-${index}` });
  await ack(hostClient, 'lobby:start-game', { commandId: 'start-game' });
  await ack(hostClient, 'question:ask', { text: '多年前有海难吗？', commandId: 'question-1' });
  let answered = false;
  for (let attempt = 0; attempt < 30 && !answered; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const current = await ack<JoinResult>(clients[1]!, 'room:resume', { code: created.roomCode, token: sessions[1]!.token });
    answered = current.snapshot.timeline.some((event) => event.type === 'answer');
  }
  assert.equal(answered, true, '规则演示主持人应完成公开回答');
  await ack(hostClient, 'submission:lock', { commandId: 'submit-host', draft: {
    event: '多年前海难后吃了同伴的肉，如今味道不同', people: '男子和同伴', motive: '愧疚', twist: '人肉与味道不一样',
  } });
  for (let index = 1; index < 8; index += 1) await ack(clients[index]!, 'submission:skip', { commandId: `skip-${index}` });
  await ack(hostClient, 'result:reveal', { commandId: 'reveal' });
  const result = (await ack<JoinResult>(clients[1]!, 'room:resume', { code: created.roomCode, token: sessions[1]!.token })).snapshot;
  assert.equal(result.phase, 'result');
  assert.equal(result.result?.stage, 'scores');
  assert.equal(result.result?.winnerIds?.length, 1);
  assert.equal(result.players.length, 8);

  clients.forEach((client) => client.disconnect());
  await stop(child);
  child = undefined;
  await start();
  const resumed = io(url, { transports: ['websocket'], reconnection: false });
  clients.push(resumed);
  await waitConnect(resumed);
  const restored = (await ack<JoinResult>(resumed, 'room:resume', { code: created.roomCode, token: created.token })).snapshot;
  assert.equal(restored.phase, 'result');
  assert.equal(restored.result?.stage, 'scores');
  assert.equal(restored.players.length, 8);
  assert.equal(restored.roomScores[created.playerId], 1);
  assert.equal(restored.players.filter((player) => player.online).length, 1);
});

test('共享口令通过 HttpOnly Cookie 验证，未授权 Socket 无法进入', { timeout: 15000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-access-'));
  const port = 36000 + Math.floor(Math.random() * 1000);
  let child: ChildProcess | undefined;
  const clients: Socket[] = [];
  t.after(async () => {
    clients.forEach((client) => client.disconnect());
    await stop(child);
    rmSync(directory, { recursive: true, force: true });
  });
  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/server/index.ts'], {
    cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATA_DIR: directory, NODE_ENV: 'production', ACCESS_CODE: 'internal-test-code', COOKIE_SECURE: 'false', AI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitHealth(port);
  const url = `http://127.0.0.1:${port}`;
  const anonymous = io(url, { transports: ['websocket'], reconnection: false });
  clients.push(anonymous);
  const denial = new Promise<Error>((resolve) => anonymous.once('connect_error', resolve));
  assert.equal((await denial).message, 'ACCESS_REQUIRED');
  anonymous.disconnect();

  const wrong = await fetch(`${url}/api/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'wrong' }) });
  assert.equal(wrong.status, 401);
  const correct = await fetch(`${url}/api/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'internal-test-code' }) });
  assert.equal(correct.status, 200);
  const setCookie = correct.headers.get('set-cookie')!;
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.doesNotMatch(setCookie, /Secure/);
  const cookie = setCookie.split(';')[0]!;
  const authorized = io(url, { transports: ['websocket'], reconnection: false, extraHeaders: { Cookie: cookie } });
  clients.push(authorized);
  await waitConnect(authorized);
  const created = await ack<JoinResult>(authorized, 'room:create', { nickname: '内部玩家' });
  assert.equal(created.snapshot.hostMode, 'demo');

  // 多次正确口令登录不应触发限流，连续 8 次错误口令仍会被 429 限制
  for (let i = 0; i < 9; i += 1) {
    const okAttempt = await fetch(`${url}/api/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'internal-test-code' }) });
    assert.equal(okAttempt.status, 200);
  }
  for (let i = 0; i < 7; i += 1) {
    const badAttempt = await fetch(`${url}/api/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'wrong' }) });
    assert.equal(badAttempt.status, 401);
  }
  const lockedAttempt = await fetch(`${url}/api/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'wrong' }) });
  assert.equal(lockedAttempt.status, 429);
});
