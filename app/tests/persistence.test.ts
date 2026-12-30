import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { adjudicate } from '../src/server/ai/adjudicator';
import { STORIES } from '../src/server/content';
import { RoomService } from '../src/server/room-service';
import { SQLiteRoomRepository } from '../src/server/sqlite-repository';

const story = STORIES[0]!;
function decision(questionId: string, factId = 'ST-SEA.f01') {
  return adjudicate(story, questionId, {
    subQuestions: ['问题'], candidateFactIds: [factId], polarity: 'affirmative', compound: false,
    falsePremise: false, premises: [], uncertainty: 0.1,
  }, []);
}

test('SQLite 重启恢复房间、私人草案、命令去重和裁决，并完成备份恢复', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-persistence-'));
  const path = join(directory, 'room.sqlite');
  const backupPath = join(directory, 'backup', 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let repository = new SQLiteRoomRepository(path);
  let service = new RoomService(repository, () => 0);
  const { room, player: host, token: hostToken } = await service.create('房主', 'host-old');
  const { player: guest, token: guestToken } = await service.join(room.code, '访客', 'guest-old');
  await service.nominate(host.id, 'n1', story.storyId);
  await service.nominate(guest.id, 'n2', story.storyId);
  await service.startVote(host.id, 'v1');
  await service.startGame(host.id, 'g1');
  const asked = await service.askQuestion(host.id, 'q1', '多年前有海难吗？');
  await service.completeQuestion(room.code, asked.questionId, decision(asked.questionId));
  await service.saveDraft(guest.id, 'draft-1', { event: '重启后仅本人可见的草案', people: '', motive: '', twist: '' });
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);
  const rawTokens = repository.db.prepare('SELECT token_hash FROM players').all() as { token_hash: string }[];
  assert.equal(rawTokens.some((row) => row.token_hash === hostToken || row.token_hash === guestToken), false);
  repository.close();

  repository = new SQLiteRoomRepository(path);
  service = new RoomService(repository, () => 0);
  const restoredRoom = service.getRoom(room.code)!;
  assert.ok(restoredRoom);
  assert.equal(restoredRoom.players.every((player) => !player.online && !player.connectionId), true);
  assert.equal(restoredRoom.decisions[asked.questionId]?.factId, 'ST-SEA.f01');
  assert.equal(Object.keys(restoredRoom.guideStates).length, 3);
  const duplicate = await service.askQuestion(host.id, 'q1', '相同 commandId 不应创建另一条问题');
  assert.equal(duplicate.questionId, asked.questionId);
  assert.equal(restoredRoom.timeline.filter((event) => event.type === 'question').length, 1);
  await service.resume(room.code, hostToken, 'host-new');
  await service.resume(room.code, guestToken, 'guest-new');
  const guestView = service.snapshot(restoredRoom, guest.id);
  const hostView = service.snapshot(restoredRoom, host.id);
  assert.equal(guestView.mySubmission.draft?.event, '重启后仅本人可见的草案');
  assert.equal(JSON.stringify(hostView).includes('重启后仅本人可见的草案'), false);
  assert.equal(restoredRoom.players.filter((player) => player.online).length, 2);

  await repository.backup(backupPath);
  repository.close();
  const restoredBackup = new SQLiteRoomRepository(backupPath);
  const backupService = new RoomService(restoredBackup, () => 0);
  const backupRoom = backupService.getRoom(room.code)!;
  assert.equal(backupRoom.timeline.filter((event) => event.type === 'answer').length, 1);
  await backupService.resume(room.code, hostToken, 'backup-host');
  assert.equal(backupService.snapshot(backupRoom, host.id).lockedStory?.storyId, story.storyId);
  restoredBackup.close();
});

test('过期房间清理会同时移除身份映射', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-ttl-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repository = new SQLiteRoomRepository(join(directory, 'ttl.sqlite'));
  const service = new RoomService(repository, () => 0, 'demo', 1);
  const { room, player } = await service.create('房主', 'socket');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(service.cleanupExpired(), 1);
  assert.equal(service.getRoom(room.code), undefined);
  await assert.rejects(service.setReady(player.id, 'after-expiry', true), /还没有加入房间|不存在/);
  repository.close();
});

test('SQLite 兼容持久化 submitCount、使用 user_version 4 并兼容旧记录', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-submit-count-'));
  const path = join(directory, 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  let repository = new SQLiteRoomRepository(path);
  let service = new RoomService(repository, () => 0);
  const { room, player: host, token: hostToken } = await service.create('房主', 'h1');
  const { player: guest } = await service.join(room.code, '访客', 'g1');
  await service.startGame(host.id, 'sg1', story.storyId);
  await service.lockSubmission(host.id, 'lock-1', { event: '首次提交', people: '', motive: '', twist: '' });
  await service.lockSubmission(host.id, 'lock-2', { event: '二次提交', people: '', motive: '', twist: '' });

  // Simulate a legacy locked record written without submitCount inside draft_json
  repository.db.prepare('UPDATE submissions SET status = ?, draft_json = ? WHERE room_code = ? AND player_id = ?')
    .run('locked', JSON.stringify({ event: '旧版提交', people: '', motive: '', twist: '' }), room.code, guest.id);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);
  repository.close();

  repository = new SQLiteRoomRepository(path);
  service = new RoomService(repository, () => 0);
  const restored = service.getRoom(room.code)!;
  assert.equal(restored.submissions[host.id]?.submitCount, 2);
  assert.equal('submitCount' in restored.submissions[host.id]!.draft, false);
  assert.equal(restored.submissions[guest.id]?.submitCount, 1);
  assert.equal('submitCount' in restored.submissions[guest.id]!.draft, false);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);

  await service.resume(room.code, hostToken, 'h2');
  const snap = service.snapshot(restored, host.id);
  assert.equal(snap.mySubmission.submitCount, 2);
  assert.equal(snap.submissions[host.id]?.submitCount, 2);
  assert.equal(snap.submissions[guest.id]?.submitCount, 1);

  // Verify roundId persists across SQLite reload and rotates when restarting the exact same story
  const firstRoundId = snap.roundId;
  assert.ok(firstRoundId);
  assert.equal('__roundId' in (restored.lockedStory ?? {}), false);
  await service.reveal(host.id, 'rev-round');
  await service.again(host.id, 'again-round');
  assert.equal(service.snapshot(service.getRoom(room.code)!, host.id).roundId, null);
  assert.deepEqual(service.getRoom(room.code)?.playedStoryIds, [story.storyId]);
  await service.join(room.code, '在线队友', 'g2-online');
  await service.startGame(host.id, 'start-same-story', story.storyId);
  const secondRoundId = service.snapshot(service.getRoom(room.code)!, host.id).roundId;
  assert.ok(secondRoundId);
  assert.notEqual(secondRoundId, firstRoundId);
  repository.close();

  repository = new SQLiteRoomRepository(path);
  const reloadedRound = repository.get(room.code)!;
  assert.equal(reloadedRound.roundId, secondRoundId);
  assert.deepEqual(reloadedRound.playedStoryIds, [story.storyId]);
  assert.equal('__roundId' in (reloadedRound.lockedStory ?? {}), false);
  repository.close();
});

test('SQLite 从 user_version 1 升级到 4 并保留既有房间数据', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-migration-'));
  const path = join(directory, 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  let repository = new SQLiteRoomRepository(path);
  const service = new RoomService(repository, () => 0);
  const { room, player: host } = await service.create('旧版房主', 'legacy-host');
  await service.join(room.code, '旧版访客', 'legacy-guest');
  await service.startGame(host.id, 'legacy-game', story.storyId);
  await service.addClue(host.id, 'legacy-clue', { kind: 'hypothesis', category: '其他', title: '旧版线索' });
  repository.db.exec('ALTER TABLE clues DROP COLUMN pinned_by_json');
  repository.db.exec('ALTER TABLE rooms DROP COLUMN played_story_ids_json');
  repository.db.exec('ALTER TABLE rooms DROP COLUMN reveal_request_json');
  repository.db.pragma('user_version = 1');
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);
  const migrated = repository.get(room.code)!;
  assert.equal(migrated.players.length, 2);
  assert.deepEqual(migrated.playedStoryIds, []);
  assert.equal(migrated.clues.length, 1);
  assert.deepEqual(migrated.clues[0]?.pinnedBy, []);
  assert.equal(migrated.revealRequest, null);
  repository.close();
});

test('SQLite 持久化线索 pinnedBy 并支持从 user_version 2 自动迁移到 4', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-clue-pin-persistence-'));
  const path = join(directory, 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  // 1. 新库读写 pinnedBy
  let repository = new SQLiteRoomRepository(path);
  let service = new RoomService(repository, () => 0);
  const { room, player: host } = await service.create('房主', 'pin-host');
  const { player: guest } = await service.join(room.code, '访客', 'pin-guest');
  await service.startGame(host.id, 'pin-start', story.storyId);
  await service.addClue(host.id, 'pin-c1', { kind: 'hypothesis', category: '手法', title: '海难线索' });
  const clueId = room.clues[0]!.id;
  await service.setCluePin(guest.id, 'pin-c1-guest', { clueId, pinned: true });
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);
  const reloaded = repository.get(room.code)!;
  assert.deepEqual(reloaded.clues[0]?.pinnedBy, [host.id, guest.id]);

  // 2. 损坏的 pinned_by_json 兜底为空数组
  repository.db.prepare('UPDATE clues SET pinned_by_json = ? WHERE id = ?').run('{bad-json', clueId);
  assert.deepEqual(repository.get(room.code)?.clues[0]?.pinnedBy, []);

  // 3. 模拟 user_version = 2 老库自动迁移到 v4
  repository.db.exec('ALTER TABLE clues DROP COLUMN pinned_by_json');
  repository.db.exec('ALTER TABLE rooms DROP COLUMN reveal_request_json');
  repository.db.pragma('user_version = 2');
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);
  const migrated = repository.get(room.code)!;
  assert.equal(migrated.clues.length, 1);
  assert.equal(migrated.clues[0]?.title, '海难线索');
  assert.deepEqual(migrated.clues[0]?.pinnedBy, []);
  assert.equal(migrated.revealRequest, null);
  service = new RoomService(repository, () => 0);
  await service.setCluePin(guest.id, 'pin-after-migrate', { clueId, pinned: true });
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.deepEqual(repository.get(room.code)?.clues[0]?.pinnedBy, [guest.id]);
  repository.close();
});

test('SQLite v3->v4 迁移、revealRequest 持久化与 revealing 状态重启清理', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-reveal-persistence-'));
  const path = join(directory, 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  // 1. 模拟 user_version = 3 旧库升级到 v4
  let repository = new SQLiteRoomRepository(path);
  let service = new RoomService(repository, () => 0);
  const { room, player: host } = await service.create('房主', 'rev-p-host');
  const { player: guest1 } = await service.join(room.code, '访客1', 'rev-p-g1');
  await service.join(room.code, '访客2', 'rev-p-g2');
  await service.startGame(host.id, 'rev-p-start', story.storyId);
  repository.db.exec('ALTER TABLE rooms DROP COLUMN reveal_request_json');
  repository.db.pragma('user_version = 3');
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 4);
  assert.equal(repository.get(room.code)?.revealRequest, null);
  assert.equal(repository.get(room.code)?.players.length, 3);
  repository.close();

  // 2. voting 状态持久化与重启恢复
  repository = new SQLiteRoomRepository(path);
  service = new RoomService(repository, () => 0);
  const loadedRoom = service.getRoom(room.code)!;
  for (const player of loadedRoom.players) {
    player.online = true;
    player.connectionId = `re-${player.id}`;
  }
  await service.requestReveal(guest1.id, 'rev-p-req');
  await service.rejectReveal(host.id, 'rev-p-rej');
  repository.close();

  repository = new SQLiteRoomRepository(path);
  const reloadedVoting = repository.get(room.code)!;
  assert.deepEqual(reloadedVoting.revealRequest, {
    requesterId: guest1.id,
    confirmedIds: [guest1.id],
    rejectedIds: [host.id],
    status: 'voting',
  });
  repository.close();

  // 3. revealing 状态重启加载后自动重置为 null（避免房间卡死）
  repository = new SQLiteRoomRepository(path);
  repository.db.prepare('UPDATE rooms SET reveal_request_json = ? WHERE code = ?').run(
    JSON.stringify({ requesterId: guest1.id, confirmedIds: [guest1.id, host.id], rejectedIds: [], status: 'revealing' }),
    room.code,
  );
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.equal(repository.get(room.code)?.revealRequest?.status, 'revealing');
  service = new RoomService(repository, () => 0);
  assert.equal(service.getRoom(room.code)?.revealRequest, null, 'RoomService 重启加载后应清理 revealing 状态');
  repository.close();
});

test('game 阶段中途加入的玩家经 SQLite 持久化与重启恢复后保留 submissions 并可继续提交与结算', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-midjoin-persistence-'));
  const path = join(directory, 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  let repository = new SQLiteRoomRepository(path);
  let service = new RoomService(repository, () => 0);
  const { room, player: host, token: hostToken } = await service.create('房主', 'mp-h');
  const { player: guest, token: guestToken } = await service.join(room.code, '访客', 'mp-g');
  await service.startGame(host.id, 'mp-sg', story.storyId);

  const { player: lateDraft, token: lateDraftToken } = await service.join(room.code, '中途草稿玩家', 'mp-ld');
  const { player: lateFresh, token: lateFreshToken } = await service.join(room.code, '中途空草稿玩家', 'mp-lf');
  await service.saveDraft(lateDraft.id, 'mp-ld-save', { event: '重启前保存的中途草稿', people: '', motive: '', twist: '' });
  repository.close();

  repository = new SQLiteRoomRepository(path);
  service = new RoomService(repository, () => 0);
  const restored = service.getRoom(room.code)!;
  assert.equal(restored.players.length, 4);
  assert.equal(restored.submissions[lateDraft.id]?.status, 'draft');
  assert.equal(restored.submissions[lateDraft.id]?.draft.event, '重启前保存的中途草稿');
  assert.equal(restored.submissions[lateFresh.id]?.status, 'draft');
  assert.equal(restored.submissions[lateFresh.id]?.submitCount, 0);

  await service.resume(room.code, hostToken, 'mp-h-2');
  await service.resume(room.code, guestToken, 'mp-g-2');
  const resumedLateDraft = await service.resume(room.code, lateDraftToken, 'mp-ld-2');
  const resumedLateFresh = await service.resume(room.code, lateFreshToken, 'mp-lf-2');
  assert.equal(resumedLateDraft.player.id, lateDraft.id);
  assert.equal(resumedLateFresh.player.id, lateFresh.id);
  assert.equal(service.snapshot(restored, lateDraft.id).mySubmission.draft?.event, '重启前保存的中途草稿');
  assert.equal(service.snapshot(restored, lateFresh.id).mySubmission.status, 'draft');

  await service.lockSubmission(lateDraft.id, 'mp-ld-lock', {
    event: '多年前海难中同伴让他吃下同伴的肉，如今真正的汤味道不同',
    people: '男子与同伴',
    motive: '愧疚',
    twist: '人肉味道不一样',
  });
  await service.lockSubmission(host.id, 'mp-h-lock', { event: '未还原', people: '', motive: '', twist: '' });
  await service.lockSubmission(guest.id, 'mp-g-lock', { event: '也没有还原', people: '', motive: '', twist: '' });
  await service.reveal(host.id, 'mp-reveal');

  const resultSnap = service.snapshot(restored, lateDraft.id);
  assert.equal(resultSnap.phase, 'result');
  assert.equal(resultSnap.result?.rows?.find((row) => row.playerId === lateDraft.id)?.score, 100);
  assert.equal(resultSnap.result?.rows?.find((row) => row.playerId === lateFresh.id)?.status, 'missing');
  repository.close();
});
