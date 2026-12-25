import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryRoomRepository } from '../src/server/repository';
import { RoomService } from '../src/server/room-service';
import { PLAYER_COLORS } from '../src/shared/contracts';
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

test('create / join 传入可选首选颜色：空闲时生效，被占用或无效时回退默认空闲颜色', async () => {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'host-color', 'c4');
  assert.equal(host.color, 'c4');

  const { player: guestSame } = await service.join(room.code, '撞色访客', 'guest-same', 'c4');
  assert.equal(guestSame.color, 'c1', '首选颜色已被占用时应回退到第一个空闲颜色 c1');

  const { player: guestFree } = await service.join(room.code, '选色访客', 'guest-free', 'c6');
  assert.equal(guestFree.color, 'c6', '空闲首选颜色应直接生效');

  const { player: guestInvalid } = await service.join(room.code, '无效色访客', 'guest-invalid', 'c99' as 'c1');
  assert.equal(guestInvalid.color, 'c2', '无效首选颜色应回退到第一个空闲颜色 c2');
  assert.equal(PLAYER_COLORS.length, 16);
  const { player: guestC16 } = await service.join(room.code, '墨青访客', 'guest-c16', 'c16');
  assert.equal(guestC16.color, 'c16');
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
  assert.equal(snapshot.players.every((player) => player.ready), true);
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
