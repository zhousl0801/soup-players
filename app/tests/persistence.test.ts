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
  assert.equal(repository.db.pragma('user_version', { simple: true }), 2);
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

test('SQLite 兼容持久化 submitCount、使用 user_version 2 并兼容旧记录', async (t) => {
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
  assert.equal(repository.db.pragma('user_version', { simple: true }), 2);
  repository.close();

  repository = new SQLiteRoomRepository(path);
  service = new RoomService(repository, () => 0);
  const restored = service.getRoom(room.code)!;
  assert.equal(restored.submissions[host.id]?.submitCount, 2);
  assert.equal('submitCount' in restored.submissions[host.id]!.draft, false);
  assert.equal(restored.submissions[guest.id]?.submitCount, 1);
  assert.equal('submitCount' in restored.submissions[guest.id]!.draft, false);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 2);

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

test('SQLite 从 user_version 1 升级并保留既有房间数据', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'soup-migration-'));
  const path = join(directory, 'room.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  let repository = new SQLiteRoomRepository(path);
  const service = new RoomService(repository, () => 0);
  const { room } = await service.create('旧版房主', 'legacy-host');
  await service.join(room.code, '旧版访客', 'legacy-guest');
  repository.db.exec('ALTER TABLE rooms DROP COLUMN played_story_ids_json');
  repository.db.pragma('user_version = 1');
  repository.close();

  repository = new SQLiteRoomRepository(path);
  assert.equal(repository.db.pragma('user_version', { simple: true }), 2);
  const migrated = repository.get(room.code)!;
  assert.equal(migrated.players.length, 2);
  assert.deepEqual(migrated.playedStoryIds, []);
  repository.close();
});
