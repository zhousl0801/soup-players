import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryRoomRepository } from '../src/server/repository';
import { RoomService } from '../src/server/room-service';
import { PLAYER_COLORS, normalizeClueTitle, normalizeFactClueKey } from '../src/shared/contracts';
import { adjudicate } from '../src/server/ai/adjudicator';
import { precisionForAttempts, rankRows, scoreSubmission } from '../src/server/scoring';
import { STORIES } from '../src/server/content';
import { DomainError } from '../src/server/types';

const perfectDraft = {
  event: '多年前的海难中，同伴让他吃下同伴的肉，如今真正的汤味道不同',
  people: '男子与同伴曾经共同流落海上',
  motive: '男子知道真相后感到愧疚',
  twist: '当年吃的是人肉，味道不一样让他发现真相',
};

test('评分是确定性的，决胜排序稳定', () => {
  const story = STORIES[0];
  assert.ok(story);
  const first = scoreSubmission(story, perfectDraft);
  const second = scoreSubmission(story, perfectDraft);
  assert.deepEqual(first, second);
  assert.equal(first.score, 100);
  const rows = rankRows([
    { playerId: 'b', score: 80, coreCausal: 1, reverse: 0 },
    { playerId: 'a', score: 80, coreCausal: 1, reverse: 0 },
    { playerId: 'c', score: 80, coreCausal: 0, reverse: 1 },
  ]);
  assert.deepEqual(rows.map((row) => row.playerId), ['a', 'b', 'c']);
});

test('固定 8 席、颜色唯一、默认已准备，第 9 人无法加入', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room } = await service.create('房主', 'host-socket');
  for (let index = 0; index < 7; index += 1) {
    await service.join(room.code, `玩家${index + 2}`, `socket-${index}`);
  }
  assert.equal(room.players.length, 8);
  assert.equal(new Set(room.players.map((player) => player.seat)).size, 8);
  assert.equal(new Set(room.players.map((player) => player.color)).size, 8);
  assert.equal(room.players.every((player) => player.ready), true);
  await assert.rejects(service.join(room.code, '第九人', 'ninth'), /8 个席位/);
});

test('create / join 传入可选首选颜色：空闲时生效，被占用或无效时按色相间距回退', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'host-color', 'c4');
  assert.equal(host.color, 'c4');

  const { player: guestSame } = await service.join(room.code, '撞色访客', 'guest-same', 'c4');
  assert.equal(guestSame.color, 'c1', '首选颜色已被占用时应回退到与已占色相距较远的空闲色');

  const { player: guestFree } = await service.join(room.code, '选色访客', 'guest-free', 'c6');
  assert.equal(guestFree.color, 'c6', '空闲首选颜色应直接生效');

  const { player: guestInvalid } = await service.join(room.code, '无效色访客', 'guest-invalid', 'c99' as 'c1');
  assert.equal(guestInvalid.color, 'c11', '无效首选颜色应按当前占色情况选择色相分散的空闲色');
  assert.equal(PLAYER_COLORS.length, 16);
  const { player: guestC16 } = await service.join(room.code, '墨青访客', 'guest-c16', 'c16');
  assert.equal(guestC16.color, 'c16');
});

test('允许同名玩家加入并保留独立身份，等待房内可直接修改昵称', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 1);
  const { room, player: host } = await service.create('同名玩家', 'same-name-host');
  const { player: guest } = await service.join(room.code, '同名玩家', 'same-name-guest');

  assert.notEqual(host.id, guest.id);
  assert.equal(room.players.filter((player) => player.nickname === '同名玩家').length, 2);

  await service.updateIdentity(guest.id, 'rename-after-join', '改名后的玩家', guest.color);
  const snapshot = service.snapshot(room, host.id);
  assert.equal(snapshot.players.find((player) => player.id === host.id)?.nickname, '同名玩家');
  assert.equal(snapshot.players.find((player) => player.id === guest.id)?.nickname, '改名后的玩家');
});

test('房主可一步选题或随机开局，并保留人数与权限校验', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 1);
  const { room, player: host, token: hostToken } = await service.create('房主', 'host-socket');
  assert.equal(host.ready, true);
  await assert.rejects(service.startGame(host.id, 'solo', 'ST-SEA'), /至少需要 2 名在线玩家/);

  const { player: guest } = await service.join(room.code, '访客', 'guest-socket');
  assert.equal(guest.ready, true);
  await service.setReady(host.id, 'unready', false);
  await service.resume(room.code, hostToken, 'host-socket-2');
  assert.equal(host.ready, true, 'lobby 阶段重连后应确保 ready=true');

  await assert.rejects(service.startGame(guest.id, 'non-host', 'ST-SEA'), /只有房主/);
  await assert.rejects(service.startGame(host.id, 'missing', 'NO-SUCH-STORY'), /不在公开题库/);

  await service.startGame(host.id, 'direct', 'ST-SEA');
  assert.equal(room.phase, 'game');
  assert.equal(room.lockedStory?.storyId, 'ST-SEA');
  assert.equal(room.timeline.some((event) => event.type === 'system' && event.text.includes('已开始新话题')), false, '开局不应插入冗余系统消息');
  assert.equal(room.timeline.length, 0);

  const randomService = new RoomService(new MemoryRoomRepository(), () => 1);
  const { room: r2, player: h2 } = await randomService.create('房主', 'h2');
  await randomService.join(r2.code, '访客', 'g2');
  await randomService.startGame(h2.id, 'rand');
  assert.equal(r2.phase, 'game');
  assert.equal(r2.lockedStory?.storyId, STORIES[1]?.storyId);
});

test('两名玩家从提名投票走到直接结算，积分跨轮且私人草案不泄露', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'host-socket');
  const { player: guest } = await service.join(room.code, '访客', 'guest-socket');
  await service.nominate(host.id, 'n1', 'ST-SEA');
  await service.nominate(host.id, 'n1', 'ST-SEA');
  assert.equal(room.candidates[0]?.nominatorIds.length, 1, '相同 commandId 不应重复写入');
  await service.nominate(guest.id, 'n2', 'ST-SEA');
  assert.equal(room.candidates.length, 1);
  assert.equal(room.candidates[0]?.nominatorIds.length, 2);
  await service.startVote(host.id, 'v1');
  await service.vote(host.id, 'v2', 'ST-SEA');
  await service.vote(guest.id, 'v3', 'ST-SEA');
  await service.startGame(host.id, 'g1');
  assert.equal(room.phase, 'game');
  assert.equal(room.lockedStory?.storyId, 'ST-SEA');
  assert.equal('answer' in (service.snapshot(room, host.id).lockedStory ?? {}), false);

  await service.saveDraft(guest.id, 'd1', { ...perfectDraft, twist: '绝不能泄露的私人草案' });
  const hostView = service.snapshot(room, host.id);
  assert.equal(hostView.submissions[guest.id]?.draft, undefined);
  assert.equal(JSON.stringify(hostView).includes('绝不能泄露的私人草案'), false);

  const asked = await service.askQuestion(host.id, 'q1', '多年前有海难吗？');
  assert.equal(asked.isNew, true);
  await service.completeQuestion(room.code, asked.questionId, { type: 'yes', text: '是。' });
  await service.sameQuestion(guest.id, 'q2', asked.questionId);
  const question = room.timeline.find((event) => event.type === 'question');
  assert.equal(question?.type === 'question' && question.askerIds.length, 2);

  await service.lockSubmission(host.id, 's1', perfectDraft);
  await service.skipSubmission(guest.id, 's2');
  await service.reveal(host.id, 'r1');
  let snapshot = service.snapshot(room, guest.id);
  assert.equal(snapshot.result?.stage, 'scores');
  assert.ok(snapshot.result?.answer);
  assert.equal(snapshot.result?.rows?.length, 2);
  assert.deepEqual(snapshot.result?.winnerIds, [host.id]);
  assert.equal(snapshot.roomScores[host.id], 1);
  assert.equal(snapshot.roomScores[guest.id] ?? 0, 0);

  await service.again(host.id, 'a1');
  snapshot = service.snapshot(room, guest.id);
  assert.equal(snapshot.phase, 'lobby');
  assert.equal(snapshot.roomScores[host.id], 1);
  assert.equal(snapshot.lockedStory, null);
  assert.deepEqual(snapshot.playedStoryIds, ['ST-SEA']);
  assert.equal(snapshot.players.every((player) => player.ready), true);
  await service.dissolve(host.id, 'clear-room-history');
  assert.deepEqual(room.roomScores, {});
  assert.deepEqual(room.playedStoryIds, []);
});

test('旧持久化房间停留在 intro 或 story 时仍可通过 advanceResult 推进', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  const { player: guest } = await service.join(room.code, '访客', 'g');
  await service.startGame(host.id, 'g1', 'ST-SEA');
  await service.lockSubmission(host.id, 's1', perfectDraft);
  await service.skipSubmission(guest.id, 's2');
  await service.reveal(host.id, 'r1');
  assert.ok(room.result);
  room.result.stage = 'intro';

  let snapshot = service.snapshot(room, guest.id);
  assert.equal(snapshot.result?.stage, 'intro');
  assert.equal(snapshot.result?.answer, undefined);
  await service.advanceResult(guest.id, 'adv-1');
  snapshot = service.snapshot(room, guest.id);
  assert.equal(snapshot.result?.stage, 'story');
  assert.ok(snapshot.result?.answer);
  assert.equal(snapshot.result?.rows, undefined);
  await service.advanceResult(guest.id, 'adv-2');
  snapshot = service.snapshot(room, guest.id);
  assert.equal(snapshot.result?.stage, 'scores');
  assert.equal(snapshot.result?.rows?.length, 2);
});

test('同一连接禁止重复建房/加房或恢复到不同玩家，同房间同玩家恢复保持幂等', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host, token: hostToken } = await service.create('房主', 'conn-host');
  const { player: guest, token: guestToken } = await service.join(room.code, '访客', 'conn-guest');
  const { room: otherRoom, token: otherToken } = await service.create('另一房主', 'conn-other');

  await assert.rejects(
    service.create('分身', 'conn-host'),
    (error: unknown) => error instanceof DomainError && error.code === 'ALREADY_IN_ROOM',
  );
  await assert.rejects(
    service.join(room.code, '分身', 'conn-host'),
    (error: unknown) => error instanceof DomainError && error.code === 'ALREADY_IN_ROOM',
  );
  await assert.rejects(
    service.join(otherRoom.code, '串房', 'conn-host'),
    (error: unknown) => error instanceof DomainError && error.code === 'ALREADY_IN_ROOM',
  );
  await assert.rejects(
    service.resume(room.code, guestToken, 'conn-host'),
    (error: unknown) => error instanceof DomainError && error.code === 'ALREADY_IN_ROOM',
  );
  await assert.rejects(
    service.resume(otherRoom.code, otherToken, 'conn-host'),
    (error: unknown) => error instanceof DomainError && error.code === 'ALREADY_IN_ROOM',
  );

  const seqBefore = room.seq;
  const resumed = await service.resume(room.code, hostToken, 'conn-host');
  assert.equal(resumed.player.id, host.id);
  assert.equal(room.seq, seqBefore, '同连接同玩家幂等恢复不应额外推进 seq');
  assert.equal(room.players.length, 2);

  await service.disconnect(host.id, 'conn-host');
  assert.equal(room.players.find((player) => player.id === host.id)?.online, false);
  await service.leave(guest.id, 'leave-guest');
  const rejoined = await service.join(room.code, '新访客', 'conn-guest');
  assert.equal(rejoined.player.online, true);

  // 并发跨房间加房竞争，同一连接仅能成功一次
  const race = await Promise.allSettled([
    service.join(room.code, '并发A', 'conn-race'),
    service.join(otherRoom.code, '并发B', 'conn-race'),
  ]);
  assert.equal(race.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(race.filter((item) => item.status === 'rejected').length, 1);
  const rejected = race.find((item): item is PromiseRejectedResult => item.status === 'rejected');
  assert.ok(rejected?.reason instanceof DomainError && rejected.reason.code === 'ALREADY_IN_ROOM');
});

test('投票阶段禁止传 storyId 绕过投票', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  await service.join(room.code, '访客', 'g');
  await service.nominate(host.id, 'n1', 'ST-SEA');
  await service.startVote(host.id, 'sv1');
  await assert.rejects(
    service.startGame(host.id, 'bypass', 'ST-LAMP'),
    (error: unknown) => error instanceof DomainError && error.code === 'INVALID_PHASE' && /投票阶段不能直接指定题目/.test(error.message),
  );
  assert.equal(room.phase, 'lobby');
  assert.equal(room.lobbyStage, 'vote');
});

test('离线缺交玩家在结算快照中 status 为 missing 且 draft 为 null', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  const { player: guest } = await service.join(room.code, '在线访客', 'g');
  const { player: offlineGuest } = await service.join(room.code, '离线访客', 'og');
  await service.startGame(host.id, 'sg1', 'ST-SEA');
  await service.saveDraft(offlineGuest.id, 'od1', { ...perfectDraft, twist: '离线未锁定的草稿' });
  await service.disconnect(offlineGuest.id, 'og');
  await service.lockSubmission(host.id, 's1', perfectDraft);
  await service.skipSubmission(guest.id, 's2');
  await service.reveal(host.id, 'r1');

  const snapshot = service.snapshot(room, host.id);
  const offlineRow = snapshot.result?.rows?.find((row) => row.playerId === offlineGuest.id);
  assert.ok(offlineRow);
  assert.equal(offlineRow.status, 'missing');
  assert.equal(offlineRow.draft, null);
  assert.equal(offlineRow.score, 0);
  assert.equal(offlineRow.eligible, false);
  assert.equal(JSON.stringify(snapshot).includes('离线未锁定的草稿'), false);
});

test('旧连接被新连接 resume 接管后无法通过 assertConnectionOwner 或 leave 操作玩家身份', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host, token: hostToken } = await service.create('房主A', 'conn-a');
  const { player: guest } = await service.join(room.code, '访客B', 'conn-b');
  assert.equal(host.isHost, true);

  const resumed = await service.resume(room.code, hostToken, 'conn-c');
  assert.equal(resumed.player.id, host.id);
  assert.equal(resumed.previousConnectionId, 'conn-a');

  assert.throws(
    () => service.assertConnectionOwner(host.id, 'conn-a'),
    (error: unknown) => error instanceof DomainError && error.code === 'SESSION_SUPERSEDED',
  );
  assert.doesNotThrow(() => service.assertConnectionOwner(host.id, 'conn-c'));

  await assert.rejects(
    service.leave(host.id, 'stale-leave-lobby', 'conn-a'),
    (error: unknown) => error instanceof DomainError && error.code === 'SESSION_SUPERSEDED',
  );
  assert.equal(room.players.length, 2);
  assert.equal(room.players.find((player) => player.id === host.id)?.isHost, true);
  assert.equal(room.players.find((player) => player.id === guest.id)?.isHost, false);
  assert.equal(room.players.find((player) => player.id === host.id)?.connectionId, 'conn-c');

  // game 阶段旧连接 leave 也应被拒绝，且不会将新连接标记为离线
  await service.startGame(host.id, 'sg-super', 'ST-SEA');
  await assert.rejects(
    service.leave(host.id, 'stale-leave-game', 'conn-a'),
    (error: unknown) => error instanceof DomainError && error.code === 'SESSION_SUPERSEDED',
  );
  assert.equal(room.players.find((player) => player.id === host.id)?.online, true);
  assert.equal(room.players.find((player) => player.id === host.id)?.connectionId, 'conn-c');

  // dissolved 阶段仍拒绝非活跃旧连接，但允许当前持有者或无连接记录的解绑离开
  await service.dissolve(host.id, 'dissolve-super');
  await assert.rejects(
    service.leave(host.id, 'stale-leave-dissolved', 'conn-a'),
    (error: unknown) => error instanceof DomainError && error.code === 'SESSION_SUPERSEDED',
  );
  await service.leave(host.id, 'owner-leave-dissolved', 'conn-c');
  assert.equal(room.players.find((player) => player.id === host.id)?.connectionId, undefined);
  await service.leave(guest.id, 'guest-leave-dissolved', 'conn-b');
});

test('create / join / resume 持久化失败时完整回滚内存状态，恢复后同一连接可重试成功', async () => {
  const backing = new MemoryRoomRepository();
  let failSave = false;
  const repo = {
    get: (code: string) => backing.get(code),
    list: () => backing.list(),
    save: (room: Parameters<MemoryRoomRepository['save']>[0]) => {
      if (failSave) throw new Error('disk full');
      backing.save(room);
    },
    delete: (code: string) => backing.delete(code),
  };
  const service = new RoomService(repo, () => 0);

  // 1. create 失败回滚
  failSave = true;
  await assert.rejects(service.create('失败房主', 'conn-create'), /disk full/);
  assert.equal(backing.list().length, 0);
  failSave = false;
  const { room, player: host, token: hostToken } = await service.create('房主', 'conn-create');
  assert.equal(room.players.length, 1);
  assert.equal(host.connectionId, 'conn-create');

  // 2. join 失败回滚
  const seqBeforeJoin = room.seq;
  const updatedBeforeJoin = room.updatedAt;
  const expiresBeforeJoin = room.expiresAt;
  const timelineBeforeJoin = room.timeline.length;
  failSave = true;
  await assert.rejects(service.join(room.code, '失败访客', 'conn-join'), /disk full/);
  assert.equal(room.players.length, 1);
  assert.equal(room.timeline.length, timelineBeforeJoin);
  assert.equal(room.seq, seqBeforeJoin);
  assert.equal(room.updatedAt, updatedBeforeJoin);
  assert.equal(room.expiresAt, expiresBeforeJoin);
  failSave = false;
  const { player: guest } = await service.join(room.code, '访客', 'conn-join');
  assert.equal(room.players.length, 2);
  assert.equal(guest.connectionId, 'conn-join');

  // 3a. resume（离线重连）失败回滚
  await service.setReady(host.id, 'unready-before-disconnect', false);
  await service.disconnect(host.id, 'conn-create');
  const seqBeforeOfflineResume = room.seq;
  const updatedBeforeOfflineResume = room.updatedAt;
  const expiresBeforeOfflineResume = room.expiresAt;
  failSave = true;
  await assert.rejects(service.resume(room.code, hostToken, 'conn-resume-1'), /disk full/);
  assert.equal(host.online, false);
  assert.equal(host.connectionId, undefined);
  assert.equal(host.ready, false);
  assert.equal(room.seq, seqBeforeOfflineResume);
  assert.equal(room.updatedAt, updatedBeforeOfflineResume);
  assert.equal(room.expiresAt, expiresBeforeOfflineResume);
  failSave = false;
  const resumed1 = await service.resume(room.code, hostToken, 'conn-resume-1');
  assert.equal(resumed1.player.online, true);
  assert.equal(resumed1.player.connectionId, 'conn-resume-1');
  assert.equal(resumed1.player.ready, true);
  assert.equal(resumed1.previousConnectionId, undefined);

  // 3b. resume（在线接管）失败回滚
  const seqBeforeTakeover = room.seq;
  const updatedBeforeTakeover = room.updatedAt;
  const expiresBeforeTakeover = room.expiresAt;
  failSave = true;
  await assert.rejects(service.resume(room.code, hostToken, 'conn-resume-2'), /disk full/);
  assert.equal(host.online, true);
  assert.equal(host.connectionId, 'conn-resume-1');
  assert.equal(room.seq, seqBeforeTakeover);
  assert.equal(room.updatedAt, updatedBeforeTakeover);
  assert.equal(room.expiresAt, expiresBeforeTakeover);
  failSave = false;
  const resumed2 = await service.resume(room.code, hostToken, 'conn-resume-2');
  assert.equal(resumed2.player.connectionId, 'conn-resume-2');
  assert.equal(resumed2.previousConnectionId, 'conn-resume-1');
});

test('多次提交递增 submitCount、按精准分折算最终分，同分时提交次数少者优先', async () => {
  assert.equal(precisionForAttempts(1), 100);
  assert.equal(precisionForAttempts(2), 90);
  assert.equal(precisionForAttempts(3), 80);
  assert.equal(precisionForAttempts(4), 70);
  assert.equal(precisionForAttempts(5), 60);
  assert.equal(precisionForAttempts(9), 60);

  const ranked = rankRows([
    { playerId: 'a', score: 90, coreCausal: 1, reverse: 1, submitCount: 2 },
    { playerId: 'b', score: 90, coreCausal: 1, reverse: 1, submitCount: 1 },
    { playerId: 'c', score: 90, coreCausal: 1, reverse: 1, submitCount: 3 },
  ]);
  assert.deepEqual(ranked.map((row) => row.playerId), ['b', 'a', 'c']);

  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: p1 } = await service.create('一次满分', 's1');
  const { player: p2 } = await service.join(room.code, '二次满分', 's2');
  const { player: p3 } = await service.join(room.code, '三次满分', 's3');
  await service.startGame(p1.id, 'sg-multi', 'ST-SEA');

  const singleFieldPerfect = {
    event: '多年前海难中同伴让他吃下同伴的肉，如今真正的汤味道不同，男子愧疚，当年吃的是人肉，味道不一样发现真相',
    people: '',
    motive: '',
    twist: '',
  };

  await service.lockSubmission(p1.id, 'p1-1', singleFieldPerfect);
  await service.lockSubmission(p2.id, 'p2-1', { event: '先猜一次', people: '', motive: '', twist: '' });
  await service.lockSubmission(p2.id, 'p2-2', singleFieldPerfect);
  await service.lockSubmission(p3.id, 'p3-1', { event: '第一次猜', people: '', motive: '', twist: '' });
  await service.lockSubmission(p3.id, 'p3-2', { event: '第二次猜', people: '', motive: '', twist: '' });
  await service.lockSubmission(p3.id, 'p3-3', singleFieldPerfect);

  const sysTexts = room.timeline.filter((event) => event.type === 'system').map((event) => event.text);
  assert.ok(sysTexts.includes('一次满分 已提交答案。'));
  assert.ok(sysTexts.includes('二次满分 重新提交了答案（第 2 次）。'));
  assert.ok(sysTexts.includes('三次满分 重新提交了答案（第 3 次）。'));

  await service.reveal(p1.id, 'reveal-multi');
  const snap = service.snapshot(room, p1.id);
  const r1 = snap.result?.rows?.find((row) => row.playerId === p1.id);
  const r2 = snap.result?.rows?.find((row) => row.playerId === p2.id);
  const r3 = snap.result?.rows?.find((row) => row.playerId === p3.id);
  assert.equal(r1?.contentScore, 100);
  assert.equal(r1?.submitCount, 1);
  assert.equal(r1?.precisionScore, 100);
  assert.equal(r1?.score, 100);
  assert.equal(r2?.contentScore, 100);
  assert.equal(r2?.submitCount, 2);
  assert.equal(r2?.precisionScore, 90);
  assert.equal(r2?.score, 90);
  assert.equal(r3?.contentScore, 100);
  assert.equal(r3?.submitCount, 3);
  assert.equal(r3?.precisionScore, 80);
  assert.equal(r3?.score, 80);
  assert.deepEqual(snap.result?.winnerIds, [p1.id]);
});

test('防否定作弊评分：QA-2 全否定错答得 0 分，混合分句独立判断，且每项含可读中文 label', () => {
  const sea = STORIES[0]!;
  const qa2Negative = {
    event: '他并未遭遇海难，没有同伴，也没吃过人肉，没发现味道不同，更没有愧疚。他只是死于车祸。',
    people: '',
    motive: '',
    twist: '',
  };
  const negativeResult = scoreSubmission(sea, qa2Negative);
  assert.equal(negativeResult.score, 0);
  assert.equal(negativeResult.coreCausal, 0);
  assert.equal(negativeResult.reverse, 0);
  for (const item of negativeResult.items) {
    assert.ok(item.label && item.label.length > 0);
    assert.equal(/\b[FCR]\d+\b/.test(item.label!), false, `label 不应暴露原始 ID: ${item.label}`);
  }

  const mixed = scoreSubmission(sea, {
    event: '他并未遭遇海难，但同伴确实让他吃了同伴的肉。',
    people: '',
    motive: '',
    twist: '',
  });
  assert.equal(mixed.items.find((item) => item.id === 'F1')?.matched, false);
  assert.equal(mixed.items.find((item) => item.id === 'F2')?.matched, true);
  assert.equal(mixed.items.find((item) => item.id === 'R1')?.matched, true);

  const ball = STORIES.find((story) => story.storyId === 'ST-BALL')!;
  const ballResult = scoreSubmission(ball, {
    event: '小狗叼走了球，第二天男孩找到了球，交到新朋友所以不难过。',
    people: '',
    motive: '',
    twist: '',
  });
  assert.equal(ballResult.score, 100);
});

test('语义评分传入 reveal 后支持同义改写满分并附 feedback 与 label', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-sem');
  const { player: guest } = await service.join(room.code, '访客', 'g-sem');
  await service.startGame(host.id, 'sg-sem', 'ST-SEA');
  await service.lockSubmission(host.id, 'lock-sem', {
    event: '船只失事后误食朋友躯体，多年后尝到正宗口味察觉差异',
    people: '主角和伙伴',
    motive: '内心极度自责',
    twist: '当年煮的是伙伴的血肉',
  });
  await service.skipSubmission(guest.id, 'skip-sem');
  await service.reveal(host.id, 'rev-sem', {
    [host.id]: {
      matchedIds: ['F1', 'F2', 'C1', 'R1', 'F3', 'INVALID_ID'],
      feedback: '完整还原了失事、误食、口味差异与自责。',
    },
  });
  const snap = service.snapshot(room, host.id);
  const hostRow = snap.result?.rows?.find((row) => row.playerId === host.id);
  const guestRow = snap.result?.rows?.find((row) => row.playerId === guest.id);
  assert.equal(hostRow?.contentScore, 100);
  assert.equal(hostRow?.score, 100);
  assert.equal(hostRow?.feedback, '完整还原了失事、误食、口味差异与自责。');
  assert.ok(hostRow?.items.every((item) => Boolean(item.label)));
  assert.ok(guestRow?.items.every((item) => Boolean(item.label)));
  assert.deepEqual(snap.result?.winnerIds, [host.id]);
});

test('对局中房主 leave 自动移交并写系统消息；房主断线离线时在线成员可揭晓', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-leave');
  const { player: guest1 } = await service.join(room.code, '队友一', 'g1-leave');
  const { player: guest2 } = await service.join(room.code, '队友二', 'g2-leave');
  await service.startGame(host.id, 'sg-leave', 'ST-SEA');

  // 房主主动离开：自动移交房主给最早加入的在线玩家并写系统消息
  await service.leave(host.id, 'host-leave-game', 'h-leave');
  assert.equal(host.online, false);
  assert.equal(host.isHost, false);
  assert.equal(guest1.isHost, true);
  assert.equal(guest2.isHost, false);
  assert.ok(room.timeline.some((event) => event.type === 'system' && event.text === '房主 暂时离开了会话，队友一 已接任房主。'));

  // 新房主在线时，其他在线成员不能越权揭晓
  await service.lockSubmission(guest1.id, 'g1-lock', perfectDraft);
  await service.skipSubmission(guest2.id, 'g2-skip');
  await assert.rejects(
    service.reveal(guest2.id, 'non-host-reveal'),
    (error: unknown) => error instanceof DomainError && error.code === 'HOST_ONLY',
  );

  // 新房主直接断线离线（未触发 leave）：在线成员可以揭晓，杜绝死锁
  await service.disconnect(guest1.id, 'g1-leave');
  await service.reveal(guest2.id, 'fallback-reveal');
  assert.equal(room.phase, 'result');
});

test('addClue 同一 sourceQuestionId 幂等防重并自动固定操作者', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-clue');
  const { player: guest } = await service.join(room.code, '访客', 'g-clue');
  await service.startGame(host.id, 'sg-clue', 'ST-SEA');
  const q1 = await service.askQuestion(host.id, 'q-clue', '多年前有海难吗？');
  await service.completeQuestion(room.code, q1.questionId, { type: 'yes', text: '是。' });

  await service.addClue(host.id, 'clue-1', { kind: 'fact', category: '时间', title: '过去有海难', sourceQuestionId: q1.questionId });
  assert.deepEqual(room.clues[0]?.pinnedBy, [host.id]);
  await service.addClue(guest.id, 'clue-2', { kind: 'fact', category: '时间', title: '重复标记的海难', sourceQuestionId: q1.questionId });
  assert.equal(room.clues.length, 1);
  assert.equal(room.clues[0]?.title, '过去有海难');
  assert.equal(room.clues[0]?.creatorId, host.id);
  assert.deepEqual(room.clues[0]?.pinnedBy, [host.id, guest.id]);

  await service.addClue(guest.id, 'clue-hypo-1', { kind: 'hypothesis', category: '其他', title: '猜测A' });
  await service.addClue(guest.id, 'clue-hypo-2', { kind: 'hypothesis', category: '其他', title: '猜测B' });
  assert.equal(room.clues.length, 3);
});

test('线索归一化去重（fact 核心内容与复核同步后 / hypothesis 跨分类）及 setCluePin 幂等与异常校验', async () => {
  assert.equal(normalizeClueTitle('  Hello   World。！？  '), 'hello world');
  assert.equal(normalizeClueTitle('他被下毒了! '), '他被下毒了');
  assert.equal(normalizeFactClueKey('#Q1 · 多年前有海难吗？ → 是。'), '多年前有海难吗？ → 是');
  assert.equal(normalizeFactClueKey('  #Q12   多年前有海难吗？ → 是!'), '多年前有海难吗？ → 是');
  assert.equal(normalizeFactClueKey('#q3·海难吗 → 不是。'), '海难吗 → 不是');

  const story = STORIES[0]!;
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-pin');
  const { player: guest } = await service.join(room.code, '访客', 'g-pin');

  // 非 game 阶段不可固定
  await assert.rejects(
    service.setCluePin(host.id, 'pin-lobby', { clueId: '00000000-0000-4000-8000-000000000001', pinned: true }),
    (error: unknown) => error instanceof DomainError && error.code === 'GAME_ONLY',
  );

  await service.startGame(host.id, 'sg-pin', story.storyId);

  // fact 核心内容去重（不同 sourceQuestionId，含复核更正后同步文本再比对）
  const q1 = await service.askQuestion(host.id, 'q-pin-1', '他是中毒了吗？');
  await service.completeQuestion(room.code, q1.questionId, adjudicate(story, q1.questionId, {
    subQuestions: ['他是中毒了吗？'], candidateFactIds: ['ST-SEA.f04'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'no',
  }, []));
  const q2 = await service.askQuestion(guest.id, 'q-pin-2', '他是中毒了吗');
  await service.completeQuestion(room.code, q2.questionId, adjudicate(story, q2.questionId, {
    subQuestions: ['他是中毒了吗'], candidateFactIds: ['ST-SEA.f04'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'yes',
  }, []));
  await service.beginChallenge(guest.id, 'ch-pin-2', q2.questionId);
  await service.completeChallenge(room.code, q2.questionId, adjudicate(story, q2.questionId, {
    subQuestions: ['他是中毒了吗'], candidateFactIds: ['ST-SEA.f04'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'no',
  }, [], { reviewMode: true }));

  await service.addClue(host.id, 'fact-pin-1', {
    kind: 'fact', category: '手法', title: '#Q1 他是中毒了吗 → 不是。', sourceQuestionId: q1.questionId,
  });
  await service.addClue(guest.id, 'fact-pin-2', {
    kind: 'fact', category: '其他', title: '#Q2 · 他是中毒了吗 → 是。', sourceQuestionId: q2.questionId,
  });
  assert.equal(room.clues.length, 1, '同步有效回答文本后核心内容相同的 fact 应去重');
  assert.equal(room.clues[0]?.creatorId, host.id, '去重应保留原创建者以不影响细节捕手统计');
  assert.deepEqual(room.clues[0]?.pinnedBy, [host.id, guest.id]);

  // hypothesis 跨分类归一化去重
  await service.addClue(host.id, 'hypo-pin-1', { kind: 'hypothesis', category: '手法', title: '  Maybe   Poison。 ' });
  await service.addClue(guest.id, 'hypo-pin-2', { kind: 'hypothesis', category: '动机', title: 'maybe poison!' });
  assert.equal(room.clues.length, 2, '跨分类归一化相同的 hypothesis 应去重');
  const hypoClue = room.clues[1]!;
  assert.equal(hypoClue.category, '手法');
  assert.equal(hypoClue.creatorId, host.id);
  assert.deepEqual(hypoClue.pinnedBy, [host.id, guest.id]);

  // setCluePin 幂等增删与快照隔离拷贝
  const seqAfterAdd = room.seq;
  await service.setCluePin(guest.id, 'pin-add-dup', { clueId: hypoClue.id, pinned: true });
  assert.equal(room.seq, seqAfterAdd, '重复固定应幂等且不推进 seq');
  await service.setCluePin(guest.id, 'pin-remove-1', { clueId: hypoClue.id, pinned: false });
  assert.deepEqual(hypoClue.pinnedBy, [host.id]);
  const seqAfterRemove = room.seq;
  await service.setCluePin(guest.id, 'pin-remove-dup', { clueId: hypoClue.id, pinned: false });
  assert.equal(room.seq, seqAfterRemove, '重复取消固定应幂等且不推进 seq');
  await service.setCluePin(guest.id, 'pin-add-back', { clueId: hypoClue.id, pinned: true });
  assert.deepEqual(hypoClue.pinnedBy, [host.id, guest.id]);

  const snap = service.snapshot(room, host.id);
  const snapClue = snap.clues.find((item) => item.id === hypoClue.id)!;
  snapClue.pinnedBy!.push('mutated-id');
  assert.deepEqual(hypoClue.pinnedBy, [host.id, guest.id], 'snapshot 应拷贝 pinnedBy 数组避免共享引用');

  // 不存在的线索报错 CLUE_NOT_FOUND
  await assert.rejects(
    service.setCluePin(host.id, 'pin-missing', { clueId: '00000000-0000-4000-8000-000000000001', pinned: true }),
    (error: unknown) => error instanceof DomainError && error.code === 'CLUE_NOT_FOUND',
  );

  // 结算奖项「细节捕手」仍归属原创建者
  await service.lockSubmission(host.id, 'pin-lock-h', perfectDraft);
  await service.skipSubmission(guest.id, 'pin-skip-g');
  await service.reveal(host.id, 'pin-reveal');
  assert.equal(room.result?.awards?.find((award) => award.id === 'clue_hunter')?.playerId, host.id);
  await assert.rejects(
    service.setCluePin(host.id, 'pin-result', { clueId: hypoClue.id, pinned: false }),
    (error: unknown) => error instanceof DomainError && error.code === 'GAME_ONLY',
  );
});

test('连续非推进回答不再触发自动提示，独立复核修正不改旧回答并更新 decisions', async () => {
  const story = STORIES[0]!;
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-stuck');
  await service.join(room.code, '访客', 'g-stuck');
  await service.startGame(host.id, 'sg-stuck', story.storyId);

  for (const [idx, answerType] of (['unknown', 'irrelevant', 'split'] as const).entries()) {
    const q = await service.askQuestion(host.id, `stuck-${idx}`, `卡壳问题 ${idx}`);
    const res = adjudicate(story, q.questionId, {
      subQuestions: [`卡壳问题 ${idx}`],
      candidateFactIds: [],
      polarity: 'affirmative',
      compound: false,
      falsePremise: false,
      premises: [],
      uncertainty: 0.5,
      directAnswer: answerType,
    }, []);
    await service.completeQuestion(room.code, q.questionId, res);
  }
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 0);

  const q4 = await service.askQuestion(host.id, 'stuck-3', '卡壳问题 3');
  await service.completeQuestion(room.code, q4.questionId, adjudicate(story, q4.questionId, {
    subQuestions: ['卡壳问题 3'], candidateFactIds: [], polarity: 'affirmative', compound: false,
    falsePremise: false, premises: [], uncertainty: 0.5, directAnswer: 'premise',
  }, []));
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 0);

  // 独立复核修正：旧回答文本不变，新增 corrected 记录并更新 decisions
  await service.beginChallenge(host.id, 'ch-q4', q4.questionId);
  const correctedDecision = adjudicate(story, q4.questionId, {
    subQuestions: ['卡壳问题 3'], candidateFactIds: ['ST-SEA.f01', 'ST-SEA.f03'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'yes',
  }, [], { reviewMode: true });
  await service.completeChallenge(room.code, q4.questionId, correctedDecision);
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 0);
  const oldAnswer = room.timeline.find((event) => event.type === 'answer' && event.questionId === q4.questionId);
  assert.equal(oldAnswer?.type === 'answer' && oldAnswer.answerType, 'premise');
  const correction = room.timeline.find((event) => event.type === 'correction' && event.questionId === q4.questionId);
  assert.equal(correction?.type === 'correction' && correction.status, 'corrected');
  assert.equal(correction?.type === 'correction' && correction.text, '复核修正：#Q4 更正为「是。」');
  assert.equal(room.decisions[q4.questionId]?.answerType, 'yes');
  assert.deepEqual(room.decisions[q4.questionId]?.coveredFactIds, ['ST-SEA.f01', 'ST-SEA.f03']);
});

test('整库 90 道题二级分类收敛为 12 个清晰分类且不含“汤”字', () => {
  const allowed = new Set(['恐怖', '悬疑', '灵异', '心理', '现实惊悚', '都市惊悚', '空间', '温情', '搞笑', '情色犯罪', '血腥犯罪', '恐怖犯罪']);
  assert.equal(STORIES.length, 90);
  const themes = new Set(STORIES.map((story) => story.theme));
  assert.equal(themes.size, 12);
  for (const theme of themes) {
    assert.ok(allowed.has(theme), `未预期的二级分类: ${theme}`);
    assert.equal(theme.includes('汤'), false, `二级分类不应包含“汤”字: ${theme}`);
  }
});

test('本地防否定评分覆盖 Astra 反例：不吃/不可能全拒，转折词不误伤肯定分句', () => {
  const sea = STORIES[0]!;
  assert.equal(scoreSubmission(sea, { event: '他不吃人肉', people: '', motive: '', twist: '' }).score, 0);
  const pivot = scoreSubmission(sea, { event: '他没有受伤但同伴救了他', people: '', motive: '', twist: '' });
  assert.ok(pivot.score > 0, '转折词后的肯定事实不应被前文否定误杀');
  assert.equal(pivot.items.find((item) => item.id === 'F2')?.matched, true);
  assert.equal(
    scoreSubmission(sea, {
      event: '他不可能遭遇海难，不可能有同伴，不可能愧疚，不可能吃人肉，不可能味道不同',
      people: '',
      motive: '',
      twist: '',
    }).score,
    0,
  );
  // 双重否定外层前缀（ST-BALL「并非不难过」）不能得分
  const ball = STORIES.find((item) => item.storyId === 'ST-BALL')!;
  assert.equal(scoreSubmission(ball, { event: '并非不难过', people: '', motive: '', twist: '' }).score, 0);
  assert.ok(scoreSubmission(ball, { event: '她一点都不难过', people: '', motive: '', twist: '' }).score > 0);
});

test('reveal 校验提交指纹与轮次：评分期间重交答案拒绝旧评分，结算行按服务端 rankRows 顺序下发，房主离线支持再来一局', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-fp');
  const { player: guest } = await service.join(room.code, '访客', 'g-fp');
  await service.startGame(host.id, 'sg-fp', 'ST-SEA');

  await service.lockSubmission(host.id, 'lock-h1', perfectDraft);
  await service.lockSubmission(guest.id, 'lock-g1', perfectDraft);
  const prepared = service.prepareRevealEvaluations(host.id, 'h-fp');

  // 语义评分进行中，访客修改提交为“完全不知道”
  await service.lockSubmission(guest.id, 'lock-g2', { event: '完全不知道', people: '', motive: '', twist: '' });
  await assert.rejects(
    service.reveal(
      host.id,
      'rev-stale-fp',
      { [guest.id]: { matchedIds: ['F1', 'F2', 'C1', 'R1', 'F3'] } },
      {
        connectionId: 'h-fp',
        expectedRoundId: prepared.roundId,
        expectedSubmissionFingerprint: prepared.submissionFingerprint,
      },
    ),
    (error: unknown) => error instanceof DomainError && error.code === 'SUBMISSIONS_CHANGED',
  );

  // 轮次不匹配时拒绝揭晓
  await assert.rejects(
    service.reveal(host.id, 'rev-stale-round', undefined, { expectedRoundId: 'wrong-round-id' }),
    (error: unknown) => error instanceof DomainError && error.code === 'ROUND_CHANGED',
  );

  // 正常揭晓：rows 已按 rankRows 排序（host 100 分排第一，guest 0 分排第二）
  const latest = service.prepareRevealEvaluations(host.id, 'h-fp');
  await service.reveal(host.id, 'rev-ok', undefined, {
    connectionId: 'h-fp',
    expectedRoundId: latest.roundId,
    expectedSubmissionFingerprint: latest.submissionFingerprint,
  });
  const snap = service.snapshot(room, guest.id);
  assert.equal(snap.result?.rows?.[0]?.playerId, host.id);
  assert.equal(snap.result?.rows?.[1]?.playerId, guest.id);
  assert.equal(snap.result?.rows?.[1]?.score, 0);

  // 房主离线时，在线成员可在结算页发起再来一局并接任房主
  await service.disconnect(host.id, 'h-fp');
  await service.again(guest.id, 'again-offline-host');
  assert.equal(room.phase, 'lobby');
  assert.equal(guest.isHost, true);
  assert.equal(host.isHost, false);
});

test('复核修正同步已确认线索、validAnswerCount 与 coveredFactIds', async () => {
  const story = STORIES[0]!;
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h-sync');
  await service.join(room.code, '访客', 'g-sync');
  await service.startGame(host.id, 'sg-sync', story.storyId);

  // 1. 原回答 yes -> 已记为线索 -> 复核更正为 unknown：撤销线索、禁止再记、validAnswerCount 归 0
  const q1 = await service.askQuestion(host.id, 'q-sync-1', '多年前发生过海难吗？');
  await service.completeQuestion(room.code, q1.questionId, adjudicate(story, q1.questionId, {
    subQuestions: ['多年前发生过海难吗？'], candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'yes',
  }, []));
  assert.equal(room.validAnswerCount, 1);
  await service.addClue(host.id, 'clue-sync-1', { kind: 'fact', category: '时间', title: '#Q1 多年前发生过海难吗？ → 是。', sourceQuestionId: q1.questionId });
  assert.equal(room.clues.length, 1);

  await service.beginChallenge(host.id, 'ch-sync-1', q1.questionId);
  await service.completeChallenge(room.code, q1.questionId, adjudicate(story, q1.questionId, {
    subQuestions: ['多年前发生过海难吗？'], candidateFactIds: [], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.9, directAnswer: 'unknown',
  }, [], { reviewMode: true }));
  assert.equal(room.clues.length, 0, '更正为不可作事实的回答后应撤销原已确认线索');
  assert.equal(room.validAnswerCount, 0, '更正为 unknown 后有效回答数应同步回落');
  await assert.rejects(
    service.addClue(host.id, 'clue-sync-1b', { kind: 'fact', category: '时间', title: '无效重记', sourceQuestionId: q1.questionId }),
    (error: unknown) => error instanceof DomainError && error.code === 'INVALID_FACT_SOURCE',
  );

  // 2. 原回答 split -> 复核更正为 yes：允许记为线索，且 correction 事件携带 newAnswerType/newText
  const q2 = await service.askQuestion(host.id, 'q-sync-2', '同伴骗他喝了人肉汤吗？');
  await service.completeQuestion(room.code, q2.questionId, adjudicate(story, q2.questionId, {
    subQuestions: ['同伴骗他喝了人肉汤吗？'], candidateFactIds: [], polarity: 'affirmative',
    compound: true, falsePremise: false, premises: [], uncertainty: 0.4, directAnswer: 'split',
  }, []));
  await service.beginChallenge(host.id, 'ch-sync-2', q2.questionId);
  await service.completeChallenge(room.code, q2.questionId, adjudicate(story, q2.questionId, {
    subQuestions: ['同伴骗他喝了人肉汤吗？'], candidateFactIds: ['ST-SEA.f02', 'ST-SEA.f03'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'yes',
  }, [], { reviewMode: true }));
  const corr2 = room.timeline.find((event) => event.type === 'correction' && event.questionId === q2.questionId);
  assert.equal(corr2?.type === 'correction' && corr2.newAnswerType, 'yes');
  assert.equal(corr2?.type === 'correction' && corr2.newText, '是。');
  assert.equal(room.validAnswerCount, 1);
  await service.addClue(host.id, 'clue-sync-2', { kind: 'fact', category: '手法', title: '#Q2 同伴骗他喝了人肉汤吗？ → 是。', sourceQuestionId: q2.questionId });
  assert.equal(room.clues.length, 1);

  // 3. 复核保持同一 answerType 但扩展 coveredFactIds 时应保留新决策
  await service.beginChallenge(host.id, 'ch-sync-2b', q2.questionId);
  await service.completeChallenge(room.code, q2.questionId, adjudicate(story, q2.questionId, {
    subQuestions: ['同伴骗他喝了人肉汤吗？'], candidateFactIds: ['ST-SEA.f01', 'ST-SEA.f02', 'ST-SEA.f03'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'yes',
  }, [], { reviewMode: true }));
  assert.deepEqual(room.decisions[q2.questionId]?.coveredFactIds, ['ST-SEA.f01', 'ST-SEA.f02', 'ST-SEA.f03']);

  // 4. 原回答 yes 复核改为 no 后，旧客户端延迟发来的旧答案线索必须按当前有效裁决重写
  const q3 = await service.askQuestion(host.id, 'q-sync-3', '他在餐厅中毒了吗？');
  await service.completeQuestion(room.code, q3.questionId, adjudicate(story, q3.questionId, {
    subQuestions: ['他在餐厅中毒了吗？'], candidateFactIds: ['ST-SEA.f04'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.2, directAnswer: 'yes',
  }, []));
  await service.beginChallenge(host.id, 'ch-sync-3', q3.questionId);
  await service.completeChallenge(room.code, q3.questionId, adjudicate(story, q3.questionId, {
    subQuestions: ['他在餐厅中毒了吗？'], candidateFactIds: ['ST-SEA.f04'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'no',
  }, [], { reviewMode: true }));
  await service.addClue(host.id, 'clue-stale-yes', {
    kind: 'fact',
    category: '其他',
    title: '#Q3 他在餐厅中毒了吗？ → 是。',
    sourceQuestionId: q3.questionId,
  });
  const staleSynced = room.clues.find((clue) => clue.sourceQuestionId === q3.questionId);
  assert.equal(staleSynced?.title, '#Q3 他在餐厅中毒了吗？ → 不是。');

  // 5. 反向更正（no -> yes）无箭头旧标题（含“不是。”后缀）及 120 字满长标题均完整保留有效结论
  const q4 = await service.askQuestion(host.id, 'q-sync-4', '他多年前遇到海难了吗？');
  await service.completeQuestion(room.code, q4.questionId, adjudicate(story, q4.questionId, {
    subQuestions: ['他多年前遇到海难了吗？'], candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.2, directAnswer: 'no',
  }, []));
  await service.beginChallenge(host.id, 'ch-sync-4', q4.questionId);
  await service.completeChallenge(room.code, q4.questionId, adjudicate(story, q4.questionId, {
    subQuestions: ['他多年前遇到海难了吗？'], candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'yes',
  }, [], { reviewMode: true }));
  await service.addClue(host.id, 'clue-stale-no-plain', {
    kind: 'fact',
    category: '其他',
    title: '#Q4 他多年前遇到海难了吗？ 不是。',
    sourceQuestionId: q4.questionId,
  });
  const reverseSynced = room.clues.find((clue) => clue.sourceQuestionId === q4.questionId);
  assert.equal(reverseSynced?.title, '#Q4 他多年前遇到海难了吗？ → 是。');

  const q5 = await service.askQuestion(host.id, 'q-sync-5', '超长标题测试');
  await service.completeQuestion(room.code, q5.questionId, adjudicate(story, q5.questionId, {
    subQuestions: ['超长标题测试'], candidateFactIds: ['ST-SEA.f02'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.2, directAnswer: 'no',
  }, []));
  await service.beginChallenge(host.id, 'ch-sync-5', q5.questionId);
  await service.completeChallenge(room.code, q5.questionId, adjudicate(story, q5.questionId, {
    subQuestions: ['超长标题测试'], candidateFactIds: ['ST-SEA.f02'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1, directAnswer: 'both',
  }, [], { reviewMode: true }));
  const longTitle = `${'长'.repeat(117)}不是。`;
  assert.equal(longTitle.length, 120);
  await service.addClue(host.id, 'clue-stale-long', {
    kind: 'fact',
    category: '其他',
    title: longTitle,
    sourceQuestionId: q5.questionId,
  });
  const longSynced = room.clues.find((clue) => clue.sourceQuestionId === q5.questionId);
  assert.ok(longSynced && longSynced.title.length <= 120);
  assert.equal(longSynced?.title.endsWith(' → 是也不是。'), true);
});

test('大厅同名离线非房主重进自动回收旧席位，房主可手动移除任意离线成员', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('Coco', 'h-ghost', 'c1');
  const { player: p1 } = await service.join(room.code, '晴人', 'g-ghost-1', 'c2');
  const { player: p2 } = await service.join(room.code, '搭档', 'g-ghost-2', 'c3');
  await service.nominate(p1.id, 'nom-p1', 'ST-SEA');

  // 晴人掉线后，换设备无旧 token 重新以同名加入：旧离线席位被清理，不出现双晴人
  await service.disconnect(p1.id, 'g-ghost-1');
  const rejoined = await service.join(room.code, '晴人', 'g-ghost-1-new', 'c2');
  assert.equal(room.players.filter((player) => player.nickname === '晴人').length, 1);
  assert.equal(room.players.length, 3);
  assert.equal(rejoined.player.color, 'c2');
  assert.equal(room.candidates.length, 0, '旧离线席位的提名应一并清理');

  // 房主移除离线成员：在线成员不可移除，非房主不可移除，离线成员可成功移除
  await assert.rejects(
    service.removeOfflinePlayer(host.id, 'kick-online', p2.id),
    (error: unknown) => error instanceof DomainError && error.code === 'PLAYER_ONLINE',
  );
  await service.disconnect(p2.id, 'g-ghost-2');
  await assert.rejects(
    service.removeOfflinePlayer(rejoined.player.id, 'kick-non-host', p2.id),
    (error: unknown) => error instanceof DomainError && error.code === 'HOST_ONLY',
  );
  await service.removeOfflinePlayer(host.id, 'kick-offline-ok', p2.id);
  assert.equal(room.players.some((player) => player.id === p2.id), false);
  assert.equal(room.players.length, 2);

  // 房主离线时，他人以房主同名加入不应删除离线房主
  await service.disconnect(host.id, 'h-ghost');
  await service.join(room.code, 'Coco', 'impostor-conn');
  assert.equal(room.players.some((player) => player.id === host.id && player.isHost), true);
});

test('新版评分：个人提交快照消除提示连坐、支持三档语义与错答扣分、先手顿悟加分及过程称号', async () => {
  const sea = STORIES[0]!;
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: earlyHost } = await service.create('早交房主', 'h-new-score');
  const { player: lateGuest } = await service.join(room.code, '后交访客', 'g-new-score');
  await service.startGame(earlyHost.id, 'sg-ns', sea.storyId);

  // 第 1 问：房主首次撬开 ST-SEA.f01 并收录为已确认线索
  const q1 = await service.askQuestion(earlyHost.id, 'ns-q1', '多年前有海难吗？');
  await service.completeQuestion(room.code, q1.questionId, adjudicate(sea, q1.questionId, {
    subQuestions: ['多年前有海难吗？'], candidateFactIds: ['ST-SEA.f01'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1,
  }, []));
  await service.addClue(earlyHost.id, 'ns-clue1', {
    kind: 'fact', category: '时间', title: '#Q1 多年前有海难吗？ → 是。', sourceQuestionId: q1.questionId,
  });

  // 房主在 0 提示、第 1 问后就锁定提交
  await service.lockSubmission(earlyHost.id, 'ns-lock-early', {
    event: '海难中误食同伴肉，多年后尝到真汤味道不同愧疚自杀', people: '', motive: '', twist: '',
  });

  // 之后访客继续问了 3 问（其中第 2 问撬开 ST-SEA.f03），并消耗 2 次提示
  const q2 = await service.askQuestion(lateGuest.id, 'ns-q2', '当时有同伴吗？');
  await service.completeQuestion(room.code, q2.questionId, adjudicate(sea, q2.questionId, {
    subQuestions: ['当时有同伴吗？'], candidateFactIds: ['ST-SEA.f03'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1,
  }, []));
  const q3 = await service.askQuestion(lateGuest.id, 'ns-q3', '天气有关吗？');
  await service.completeQuestion(room.code, q3.questionId, { type: 'irrelevant', text: '无关。' });
  const q4 = await service.askQuestion(lateGuest.id, 'ns-q4', '味道不同吗？');
  await service.completeQuestion(room.code, q4.questionId, adjudicate(sea, q4.questionId, {
    subQuestions: ['味道不同吗？'], candidateFactIds: ['ST-SEA.f05'], polarity: 'affirmative',
    compound: false, falsePremise: false, premises: [], uncertainty: 0.1,
  }, []));

  for (let i = 1; i <= 2; i += 1) {
    await service.requestHint(lateGuest.id, `ns-hreq-${i}`);
    await service.confirmHint(earlyHost.id, `ns-hconf-${i}`);
  }

  // 访客在第 4 问且已用 2 次提示后才提交
  await service.lockSubmission(lateGuest.id, 'ns-lock-late', {
    event: '可能海难吃了同伴，也可能是餐厅下毒谋杀', people: '', motive: '', twist: '',
  });

  await service.reveal(earlyHost.id, 'ns-reveal', {
    [earlyHost.id]: {
      matchedIds: ['F1', 'F2', 'C1', 'R1'],
      itemStatuses: { F1: 'full', F2: 'full', C1: 'full', R1: 'full', F3: 'partial' }, // 15+15+35+20+8 = 93
      contradictionPenalty: 0,
      feedback: '核心因果与反转一击命中，味道细节略简。',
    },
    [lateGuest.id]: {
      matchedIds: ['F1', 'F2'],
      itemStatuses: { F1: 'full', F2: 'full', C1: 'partial', R1: 'partial', F3: 'miss' }, // 15+15+18+10 = 58
      contradictionPenalty: 15,
      contradictionNote: '同时押宝了餐厅下毒谋杀的冲突猜想',
      feedback: '方向沾边，但夹带了互相矛盾的猜想。',
    },
  });

  const result = room.result!;
  assert.equal(result.hintCount, 2);
  assert.equal(result.totalQuestions, 4);
  assert.equal(result.keyMoments?.length, 3);

  const earlyRow = result.rows.find((row) => row.playerId === earlyHost.id)!;
  const lateRow = result.rows.find((row) => row.playerId === lateGuest.id)!;

  // 房主在 0 提示时锁定，不受后续 2 次提示连坐；并且早 3 问锁定获得 +4 先手顿悟补偿
  assert.equal(earlyRow.hintsUsedAtSubmit, 0);
  assert.equal(earlyRow.precisionScore, 100);
  assert.equal(earlyRow.contentScore, 93);
  assert.equal(earlyRow.earlyBonus, 4);
  assert.equal(earlyRow.score, 97);
  assert.equal(earlyRow.items.find((item) => item.id === 'F3')?.matchStatus, 'partial');
  assert.equal(earlyRow.items.find((item) => item.id === 'F3')?.earnedWeight, 8);

  // 访客在 2 提示后锁定（精准分 90），且含 15 分错答扣分：round((58 - 15) * 0.9) = 39
  assert.equal(lateRow.hintsUsedAtSubmit, 2);
  assert.equal(lateRow.precisionScore, 90);
  assert.equal(lateRow.contradictionPenalty, 15);
  assert.equal(lateRow.contradictionNote, '同时押宝了餐厅下毒谋杀的冲突猜想');
  assert.equal(lateRow.score, 39);

  // 高光称号：最佳推理、破冰神探（访客撬开 2 条 > 房主 1 条）、一眼洞穿（房主）、细节捕手（房主）
  assert.equal(result.awards?.find((a) => a.id === 'best_deduction')?.playerId, earlyHost.id);
  assert.equal(result.awards?.find((a) => a.id === 'icebreaker')?.playerId, lateGuest.id);
  assert.equal(result.awards?.find((a) => a.id === 'sharp_insight')?.playerId, earlyHost.id);
  assert.equal(result.awards?.find((a) => a.id === 'clue_hunter')?.playerId, earlyHost.id);
  assert.ok(result.roundSummary?.includes('早交房主'));
});

test('过半提交揭晓策略：2/3/4/5 人严格过半边界、skip 兼容、缺交结算与权限校验', async () => {
  const cases = [
    { total: 2, failLocked: 1, passLocked: 2 },
    { total: 3, failLocked: 1, passLocked: 2 },
    { total: 4, failLocked: 2, passLocked: 3 },
    { total: 5, failLocked: 2, passLocked: 3 },
  ];

  for (const { total, failLocked, passLocked } of cases) {
    const service = new RoomService(new MemoryRoomRepository(), () => 0);
    const { room, player: host } = await service.create(`房主${total}`, `h-${total}`);
    const players = [host];
    for (let i = 1; i < total; i += 1) {
      const { player } = await service.join(room.code, `成员${i}`, `g-${total}-${i}`);
      players.push(player);
    }
    await service.startGame(host.id, `sg-${total}`, 'ST-SEA');

    for (let i = 0; i < failLocked; i += 1) {
      await service.lockSubmission(players[i]!.id, `fail-lock-${total}-${i}`, perfectDraft);
    }
    assert.throws(
      () => service.prepareRevealEvaluations(host.id, `h-${total}`),
      (error: unknown) => error instanceof DomainError && error.code === 'SUBMISSIONS_PENDING',
      `${total} 人局仅 ${failLocked} 人提交时 prepareRevealEvaluations 应拒绝`,
    );
    await assert.rejects(
      service.reveal(host.id, `fail-rev-${total}`),
      (error: unknown) => error instanceof DomainError && error.code === 'SUBMISSIONS_PENDING',
      `${total} 人局仅 ${failLocked} 人提交时 reveal 应拒绝`,
    );

    await service.lockSubmission(players[passLocked - 1]!.id, `pass-lock-${total}`, perfectDraft);

    // 房主在线时非房主仍不可直接揭晓
    await assert.rejects(
      service.reveal(players[1]!.id, `non-host-rev-${total}`),
      (error: unknown) => error instanceof DomainError && error.code === 'HOST_ONLY',
    );

    const prepared = service.prepareRevealEvaluations(host.id, `h-${total}`);
    assert.equal(prepared.submissions.length, passLocked);
    await service.reveal(host.id, `pass-rev-${total}`);
    assert.equal(room.phase, 'result');
    for (let i = passLocked; i < total; i += 1) {
      const missingRow = room.result?.rows.find((row) => row.playerId === players[i]!.id);
      assert.equal(missingRow?.status, 'missing');
      assert.equal(missingRow?.draft, null);
      assert.equal(missingRow?.score, 0);
    }
  }

  // 兼容全员 locked/skip：3 人局 1 locked + 2 skip 仍可揭晓；直接揭晓会清理进行中的投票
  const skipService = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room: skipRoom, player: skipHost } = await skipService.create('房主', 'sh');
  const { player: sg1 } = await skipService.join(skipRoom.code, '队友1', 'sg1');
  const { player: sg2 } = await skipService.join(skipRoom.code, '队友2', 'sg2');
  await skipService.startGame(skipHost.id, 'sg-skip-compat', 'ST-SEA');
  await skipService.requestHint(sg1.id, 'hr-clear');
  await skipService.requestReveal(sg2.id, 'rr-clear');
  assert.ok(skipRoom.hintRequest);
  assert.ok(skipRoom.revealRequest);
  await skipService.lockSubmission(skipHost.id, 'sl-h', perfectDraft);
  await skipService.skipSubmission(sg1.id, 'ss-1');
  await skipService.skipSubmission(sg2.id, 'ss-2');
  await skipService.reveal(skipHost.id, 'rev-skip-compat');
  assert.equal(skipRoom.phase, 'result');
  assert.equal(skipRoom.hintRequest, null);
  assert.equal(skipRoom.revealRequest, null);
});

test('揭晓投票：过半同意自动揭晓、反对否决取消、改票互斥、离线不计分母、取消权限与 revealing 状态锁定', async () => {
  // 1. 5 人局（严格过半需 3 票）：反对 2 人不取消，改票支持与第 3 人反对否决
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'vh');
  const guests: Array<typeof host> = [];
  for (let i = 1; i <= 4; i += 1) {
    guests.push((await service.join(room.code, `成员${i}`, `vg${i}`)).player);
  }
  await service.startGame(host.id, 'vg-start', 'ST-SEA');

  // 无进行中投票时操作均拒绝
  await assert.rejects(
    service.confirmReveal(host.id, 'no-req-confirm'),
    (error: unknown) => error instanceof DomainError && error.code === 'NO_REVEAL_REQUEST',
  );

  // 非房主在 0 人提交时也可发起揭晓投票
  const req1 = await service.requestReveal(guests[0]!.id, 'vr-1');
  assert.equal(req1.approved, false);
  assert.equal(service.snapshot(room, host.id).revealRequest?.requiredVotes, 3);
  await assert.rejects(
    service.requestReveal(host.id, 'vr-dup'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_REQUEST_EXISTS',
  );

  // 其他非房主无权取消
  await assert.rejects(
    service.cancelReveal(guests[1]!.id, 'vc-denied'),
    (error: unknown) => error instanceof DomainError && error.code === 'NOT_ALLOWED',
  );

  // 2 人反对仍可能达成 3 票，不取消；guests[1] 随后改票同意
  await service.rejectReveal(guests[1]!.id, 'vrj-1');
  await service.rejectReveal(guests[2]!.id, 'vrj-2');
  assert.ok(room.revealRequest);
  await service.confirmReveal(guests[1]!.id, 'vcf-switch');
  assert.deepEqual(room.revealRequest?.rejectedIds, [guests[2]!.id]);
  assert.deepEqual(room.revealRequest?.confirmedIds, [guests[0]!.id, guests[1]!.id]);

  // guests[1] 再改回反对 + guests[3] 反对 => 5 - 3 = 2 < 3 自动取消
  await service.rejectReveal(guests[1]!.id, 'vrj-switch-back');
  assert.ok(room.revealRequest);
  await service.rejectReveal(guests[3]!.id, 'vrj-3');
  assert.equal(room.revealRequest, null);
  assert.ok(room.timeline.some((event) => event.type === 'system' && event.text === '揭晓投票未获过半同意，已取消。'));

  // 发起人与房主均可取消
  await service.requestReveal(guests[0]!.id, 'vr-2');
  await service.cancelReveal(host.id, 'vc-host');
  assert.equal(room.revealRequest, null);
  await service.requestReveal(guests[0]!.id, 'vr-3');
  await service.cancelReveal(guests[0]!.id, 'vc-requester');
  assert.equal(room.revealRequest, null);

  // 离线成员不计入在线分母：2 人离线 => 在线 3 人，严格过半需 2 票
  await service.disconnect(guests[2]!.id, 'vg3');
  await service.disconnect(guests[3]!.id, 'vg4');
  await assert.rejects(
    service.requestReveal(guests[2]!.id, 'vr-offline'),
    (error: unknown) => error instanceof DomainError && error.code === 'PLAYER_OFFLINE',
  );
  await service.lockSubmission(host.id, 'vl-host', perfectDraft);
  await service.requestHint(host.id, 'vh-clear');
  await service.requestReveal(guests[0]!.id, 'vr-online-3');
  assert.equal(service.snapshot(room, host.id).revealRequest?.requiredVotes, 2);
  const passed = await service.confirmReveal(guests[1]!.id, 'vcf-pass-3');
  assert.equal(passed.approved, true);
  assert.equal(room.phase, 'result');
  assert.equal(room.revealRequest, null);
  assert.equal(room.hintRequest, null);
  assert.equal(room.result?.rows.find((row) => row.playerId === guests[0]!.id)?.status, 'missing');
  assert.equal(room.result?.rows.find((row) => row.playerId === guests[2]!.id)?.status, 'missing');

  // 2. 延迟结算模式（openai-compatible）：进入 revealing 后禁止修改答案与重复揭晓/投票/取消，并支持 1 人直通与结算完成
  const asyncService = new RoomService(new MemoryRoomRepository(), () => 0, 'openai-compatible');
  const { room: ar, player: ah } = await asyncService.create('异步房主', 'ah');
  const { player: ag } = await asyncService.join(ar.code, '异步访客', 'ag');
  await asyncService.startGame(ah.id, 'asg', 'ST-SEA');
  await asyncService.lockSubmission(ah.id, 'al-1', perfectDraft);
  await asyncService.requestReveal(ag.id, 'ar-1', { deferReveal: true });
  const deferred = await asyncService.confirmReveal(ah.id, 'ac-1', { deferReveal: true });
  assert.equal(deferred.approved, true);
  assert.equal(ar.revealRequest?.status, 'revealing');
  assert.equal(ar.phase, 'game');

  await assert.rejects(
    asyncService.saveDraft(ag.id, 'ab-save', perfectDraft),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.lockSubmission(ah.id, 'ab-lock', perfectDraft),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.skipSubmission(ag.id, 'ab-skip'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.requestReveal(ah.id, 'ab-req'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.confirmReveal(ah.id, 'ab-conf'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.rejectReveal(ag.id, 'ab-rej'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.cancelReveal(ah.id, 'ab-cancel'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  assert.throws(
    () => asyncService.prepareRevealEvaluations(ah.id, 'ah'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  await assert.rejects(
    asyncService.reveal(ah.id, 'ab-rev'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );

  const work = asyncService.revealVoteWork(ar.code, ar.roundId ?? null);
  assert.equal(work.submissions.length, 1);
  await asyncService.completeRevealVote(ar.code, { [ah.id]: { matchedIds: ['F1', 'F2', 'C1', 'R1', 'F3'], feedback: '投票异步语义评分' } }, ar.roundId ?? null);
  assert.equal(ar.phase, 'result');
  assert.equal(ar.revealRequest, null);
  assert.equal(ar.result?.rows.find((row) => row.playerId === ah.id)?.feedback, '投票异步语义评分');

  // 单人在线发起投票：非延迟模式直接揭晓，延迟模式进入 revealing
  await asyncService.again(ah.id, 'a-again');
  await asyncService.startGame(ah.id, 'asg-2', 'ST-SEA');
  await asyncService.disconnect(ag.id, 'ag');
  const soloDeferred = await asyncService.requestReveal(ah.id, 'ar-solo-defer', { deferReveal: true });
  assert.equal(soloDeferred.approved, true);
  assert.equal(asyncService.snapshot(ar, ah.id).revealRequest?.status, 'revealing');
  await asyncService.completeRevealVote(ar.code, undefined, ar.roundId ?? null);
  assert.equal(ar.phase, 'result');
  assert.equal(asyncService.snapshot(ar, ah.id).revealRequest, null);
});

test('game 阶段允许新玩家加入：初始化 submissions、可见历史、参与互动与按全局状态结算', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'mj-h', 'c1');
  const { player: guest } = await service.join(room.code, '队友', 'mj-g', 'c2');
  await service.startGame(host.id, 'mj-sg', 'ST-SEA');

  const q1 = await service.askQuestion(host.id, 'mj-q1', '多年前有海难吗？');
  await service.completeQuestion(room.code, q1.questionId, { type: 'yes', text: '是。' });
  await service.requestHint(host.id, 'mj-hreq');
  await service.confirmHint(guest.id, 'mj-hconf');
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 1);

  const { player: late } = await service.join(room.code, '中途加入者', 'mj-late', 'c2');
  assert.equal(late.seat, 3);
  assert.notEqual(late.color, host.color);
  assert.notEqual(late.color, guest.color);
  assert.deepEqual(room.submissions[late.id], {
    status: 'draft',
    draft: { event: '', people: '', motive: '', twist: '' },
    submitCount: 0,
  });

  const lateSnap = service.snapshot(room, late.id);
  assert.equal(lateSnap.phase, 'game');
  assert.equal(lateSnap.lockedStory?.storyId, 'ST-SEA');
  assert.equal(lateSnap.mySubmission.status, 'draft');
  assert.equal(lateSnap.mySubmission.submitCount, 0);
  assert.ok(lateSnap.timeline.some((event) => event.type === 'question' && event.questionId === q1.questionId));
  assert.ok(lateSnap.timeline.some((event) => event.type === 'answer' && event.questionId === q1.questionId));
  assert.ok(lateSnap.timeline.some((event) => event.type === 'system' && event.text === '中途加入者 加入了会话。'));

  await service.sendDiscussion(late.id, 'mj-chat', '我刚进来看懂了！');
  const q2 = await service.askQuestion(late.id, 'mj-q2', '当时有同伴吗？');
  await service.completeQuestion(room.code, q2.questionId, { type: 'yes', text: '是。' });
  await service.lockSubmission(late.id, 'mj-late-lock', perfectDraft);
  await service.lockSubmission(host.id, 'mj-host-lock', { event: '完全不知道', people: '', motive: '', twist: '' });
  await service.skipSubmission(guest.id, 'mj-guest-skip');
  await service.reveal(host.id, 'mj-reveal');

  const resultSnap = service.snapshot(room, late.id);
  assert.equal(resultSnap.phase, 'result');
  const lateRow = resultSnap.result?.rows?.find((row) => row.playerId === late.id);
  assert.ok(lateRow);
  assert.equal(lateRow.status, 'locked');
  assert.equal(lateRow.hintsUsedAtSubmit, 1);
  assert.equal(lateRow.questionsAtSubmit, 2);
  assert.equal(lateRow.contentScore, 100);
  assert.equal(lateRow.precisionScore, 95);
  assert.equal(lateRow.score, 95);
  assert.equal(lateRow.contribution?.totalQuestions, 1);
  assert.deepEqual(resultSnap.result?.winnerIds, [late.id]);
  assert.equal(resultSnap.roomScores[late.id], 1);
});

test('game 阶段同名加入不覆盖离线非房主，满 8 席（含离线）拒绝加入', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'dup-h');
  const { player: offlineGuest, token: offlineToken } = await service.join(room.code, '同名成员', 'dup-off');
  await service.startGame(host.id, 'dup-sg', 'ST-SEA');

  const q1 = await service.askQuestion(offlineGuest.id, 'dup-q1', '有海难吗？');
  await service.saveDraft(offlineGuest.id, 'dup-draft', { event: '离线草稿', people: '', motive: '', twist: '' });
  await service.disconnect(offlineGuest.id, 'dup-off');

  const { player: newcomer } = await service.join(room.code, '同名成员', 'dup-new');
  assert.notEqual(newcomer.id, offlineGuest.id);
  assert.equal(room.players.length, 3);
  assert.equal(room.players.find((player) => player.id === offlineGuest.id)?.seat, 2);
  assert.equal(room.players.find((player) => player.id === offlineGuest.id)?.online, false);
  const q1Event = room.timeline.find((event) => event.type === 'question' && event.questionId === q1.questionId);
  assert.equal(q1Event?.type === 'question' ? q1Event.actorId : undefined, offlineGuest.id);
  assert.equal(room.submissions[offlineGuest.id]?.draft.event, '离线草稿');

  // 原离线成员仍可通过令牌恢复身份
  const resumed = await service.resume(room.code, offlineToken, 'dup-off-back');
  assert.equal(resumed.player.id, offlineGuest.id);
  assert.equal(resumed.player.online, true);
  assert.equal(service.snapshot(room, offlineGuest.id).mySubmission.draft?.event, '离线草稿');

  // 填满 8 席并将同名非房主置为离线，第 9 人仍返回 ROOM_FULL
  for (let i = 0; i < 5; i += 1) {
    await service.join(room.code, `补位${i}`, `fill-${i}`);
  }
  assert.equal(room.players.length, 8);
  await service.disconnect(offlineGuest.id, 'dup-off-back');
  await assert.rejects(
    service.join(room.code, '同名成员', 'ninth-game'),
    (error: unknown) => error instanceof DomainError && error.code === 'ROOM_FULL',
  );
  assert.equal(room.players.length, 8);
  assert.equal(room.players.some((player) => player.id === offlineGuest.id), true);
});

test('dissolved 阶段与 game revealing 阶段拒绝新玩家加入', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0, 'openai-compatible');
  const { room, player: host } = await service.create('房主', 'block-h');
  const { player: guest } = await service.join(room.code, '访客', 'block-g');
  await service.startGame(host.id, 'block-sg', 'ST-SEA');

  await service.requestReveal(guest.id, 'block-rr', { deferReveal: true });
  await service.confirmReveal(host.id, 'block-rc', { deferReveal: true });
  assert.equal(room.revealRequest?.status, 'revealing');
  await assert.rejects(
    service.join(room.code, '评分中闯入者', 'block-late'),
    (error: unknown) => error instanceof DomainError && error.code === 'REVEAL_IN_PROGRESS',
  );
  assert.equal(room.players.length, 2);

  await service.completeRevealVote(room.code, undefined, room.roundId ?? null);
  await service.dissolve(host.id, 'block-dissolve');
  await assert.rejects(
    service.join(room.code, '解散后访客', 'block-after-dissolve'),
    (error: unknown) => error instanceof DomainError && error.code === 'ROOM_DISSOLVED',
  );
  assert.equal(room.players.length, 2);
});

test('game 阶段 join 保存失败时完整回滚新玩家与新增 submissions 记录', async () => {
  const backing = new MemoryRoomRepository();
  let failSave = false;
  const repo = {
    get: (code: string) => backing.get(code),
    list: () => backing.list(),
    save: (room: Parameters<MemoryRoomRepository['save']>[0]) => {
      if (failSave) throw new Error('disk full');
      backing.save(room);
    },
    delete: (code: string) => backing.delete(code),
  };
  const service = new RoomService(repo, () => 0);
  const { room, player: host } = await service.create('房主', 'rb-h');
  await service.join(room.code, '访客', 'rb-g');
  await service.startGame(host.id, 'rb-sg', 'ST-SEA');

  const prevPlayers = room.players.map((player) => player.id);
  const prevSubKeys = Object.keys(room.submissions);
  const prevTimelineLen = room.timeline.length;
  const prevSeq = room.seq;
  const prevUpdatedAt = room.updatedAt;
  const prevExpiresAt = room.expiresAt;

  failSave = true;
  await assert.rejects(service.join(room.code, '失败新玩家', 'rb-late'), /disk full/);
  assert.deepEqual(room.players.map((player) => player.id), prevPlayers);
  assert.deepEqual(Object.keys(room.submissions), prevSubKeys);
  assert.equal(room.timeline.length, prevTimelineLen);
  assert.equal(room.seq, prevSeq);
  assert.equal(room.updatedAt, prevUpdatedAt);
  assert.equal(room.expiresAt, prevExpiresAt);

  failSave = false;
  const retried = await service.join(room.code, '重试新玩家', 'rb-late');
  assert.equal(room.players.length, 3);
  assert.ok(room.submissions[retried.player.id]);
});

test('game 中途加入动态更新 hint/reveal 投票阈值并可参与表态，异步揭晓期间加入触发 SUBMISSIONS_CHANGED', async () => {
  // 1. 提示投票：4 -> 5 人时 requiredVotes 从 2 变为 3，新玩家可同意或反对
  const hintService = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room: hRoom, player: hHost } = await hintService.create('房主', 'hv-h');
  const hGuests = [
    (await hintService.join(hRoom.code, 'G1', 'hv-g1')).player,
    (await hintService.join(hRoom.code, 'G2', 'hv-g2')).player,
    (await hintService.join(hRoom.code, 'G3', 'hv-g3')).player,
  ];
  await hintService.startGame(hHost.id, 'hv-sg', 'ST-SEA');

  await hintService.requestHint(hGuests[0]!.id, 'hv-req');
  assert.equal(hintService.snapshot(hRoom, hHost.id).hintRequest?.requiredVotes, 2);

  const { player: hNew } = await hintService.join(hRoom.code, '新成员H', 'hv-new');
  assert.equal(hintService.snapshot(hRoom, hNew.id).hintRequest?.requiredVotes, 3);

  const hConf1 = await hintService.confirmHint(hGuests[1]!.id, 'hv-c1');
  assert.equal(hConf1.approved, false, '在线增至 5 人后 2 票不应直接通过提示投票');
  await hintService.rejectHint(hNew.id, 'hv-new-rej');
  assert.deepEqual(hRoom.hintRequest?.rejectedIds, [hNew.id]);
  const hConf2 = await hintService.confirmHint(hNew.id, 'hv-new-conf');
  assert.equal(hConf2.approved, true);
  assert.equal(hRoom.timeline.filter((event) => event.type === 'hint').length, 1);

  // 2. 揭晓投票：3 -> 4 人时 requiredVotes 从 2 变为 3，新玩家可参与反对并否决或同意通过
  const revService = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room: rRoom, player: rHost } = await revService.create('房主', 'rv-h');
  const rG1 = (await revService.join(rRoom.code, 'G1', 'rv-g1')).player;
  const rG2 = (await revService.join(rRoom.code, 'G2', 'rv-g2')).player;
  await revService.startGame(rHost.id, 'rv-sg', 'ST-SEA');

  await revService.requestReveal(rG1.id, 'rv-req');
  assert.equal(revService.snapshot(rRoom, rHost.id).revealRequest?.requiredVotes, 2);

  const { player: rNew } = await revService.join(rRoom.code, '新成员R', 'rv-new');
  assert.equal(revService.snapshot(rRoom, rNew.id).revealRequest?.requiredVotes, 3);

  const rConf1 = await revService.confirmReveal(rG2.id, 'rv-c1');
  assert.equal(rConf1.approved, false, '在线增至 4 人后 2 票不应直接通过揭晓投票');
  await revService.rejectReveal(rNew.id, 'rv-new-rej');
  assert.deepEqual(rRoom.revealRequest?.rejectedIds, [rNew.id]);
  await revService.rejectReveal(rHost.id, 'rv-host-rej');
  assert.equal(rRoom.revealRequest, null, '4 人中 2 人反对应取消揭晓投票');

  await revService.requestReveal(rG1.id, 'rv-req-2');
  await revService.confirmReveal(rG2.id, 'rv-c2');
  const rConfFinal = await revService.confirmReveal(rNew.id, 'rv-new-conf');
  assert.equal(rConfFinal.approved, true);
  assert.equal(rRoom.phase, 'result');
  assert.equal(rRoom.result?.rows.find((row) => row.playerId === rNew.id)?.status, 'missing');

  // 3. 房主异步揭晓期间新玩家加入触发 submissionFingerprint 变化，拒绝旧揭晓
  const fpService = new RoomService(new MemoryRoomRepository(), () => 0, 'openai-compatible');
  const { room: fpRoom, player: fpHost } = await fpService.create('房主', 'fpj-h');
  const fpGuest = (await fpService.join(fpRoom.code, '访客', 'fpj-g')).player;
  await fpService.startGame(fpHost.id, 'fpj-sg', 'ST-SEA');
  await fpService.lockSubmission(fpHost.id, 'fpj-lh', perfectDraft);
  await fpService.lockSubmission(fpGuest.id, 'fpj-lg', perfectDraft);
  const prepared = fpService.prepareRevealEvaluations(fpHost.id, 'fpj-h');

  const { player: fpLate } = await fpService.join(fpRoom.code, '迟到玩家', 'fpj-late');
  await assert.rejects(
    fpService.reveal(
      fpHost.id,
      'fpj-rev-stale',
      { [fpHost.id]: { matchedIds: ['F1', 'F2', 'C1', 'R1', 'F3'] } },
      {
        connectionId: 'fpj-h',
        expectedRoundId: prepared.roundId,
        expectedSubmissionFingerprint: prepared.submissionFingerprint,
      },
    ),
    (error: unknown) => error instanceof DomainError && error.code === 'SUBMISSIONS_CHANGED',
  );
  assert.equal(fpRoom.phase, 'game');

  const latest = fpService.prepareRevealEvaluations(fpHost.id, 'fpj-h');
  await fpService.reveal(fpHost.id, 'fpj-rev-ok', undefined, {
    connectionId: 'fpj-h',
    expectedRoundId: latest.roundId,
    expectedSubmissionFingerprint: latest.submissionFingerprint,
  });
  assert.equal(fpRoom.phase, 'result');
  assert.equal(fpRoom.result?.rows.find((row) => row.playerId === fpLate.id)?.status, 'missing');
});

test('result 阶段允许新玩家加入：不修改当轮 result.rows，累计积分可见，再来一局后共同进入 lobby', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'resj-h');
  const { player: guest } = await service.join(room.code, '访客', 'resj-g');
  await service.startGame(host.id, 'resj-sg', 'ST-SEA');
  await service.lockSubmission(host.id, 'resj-lh', perfectDraft);
  await service.skipSubmission(guest.id, 'resj-sg-skip');
  await service.reveal(host.id, 'resj-rev');

  const rowsBefore = room.result?.rows.map((row) => row.playerId);
  const { player: late } = await service.join(room.code, '结算新客', 'resj-late');
  assert.equal(room.submissions[late.id], undefined);
  assert.deepEqual(room.result?.rows.map((row) => row.playerId), rowsBefore);

  const lateSnap = service.snapshot(room, late.id);
  assert.equal(lateSnap.phase, 'result');
  assert.equal(lateSnap.roomScores[host.id], 1);
  assert.equal(lateSnap.result?.rows?.some((row) => row.playerId === late.id), false);
  assert.ok(lateSnap.timeline.some((event) => event.type === 'system' && event.text === '结算新客 加入了会话。'));

  await service.again(host.id, 'resj-again');
  const lobbySnap = service.snapshot(room, late.id);
  assert.equal(lobbySnap.phase, 'lobby');
  assert.equal(lobbySnap.players.length, 3);
  assert.equal(lobbySnap.players.every((player) => player.ready), true);
  assert.equal(lobbySnap.roomScores[host.id], 1);
});
