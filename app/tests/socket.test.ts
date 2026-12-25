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
