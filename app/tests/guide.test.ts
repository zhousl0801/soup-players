import assert from 'node:assert/strict';
import test from 'node:test';
import { adjudicate } from '../src/server/ai/adjudicator';
import { STORIES } from '../src/server/content';
import { MemoryRoomRepository } from '../src/server/repository';
import { RoomService } from '../src/server/room-service';

const story = STORIES[0]!;
async function startedRoom() {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  const { player: guest } = await service.join(room.code, '访客', 'g');
  await service.nominate(host.id, 'n1', story.storyId);
  await service.nominate(guest.id, 'n2', story.storyId);
  await service.startVote(host.id, 'v1');
  await service.startGame(host.id, 'g1');
  return { service, room, host, guest };
}
function decision(questionId: string, factId: string) {
  return adjudicate(story, questionId, {
    subQuestions: ['问题'], candidateFactIds: [factId], polarity: 'affirmative', compound: false,
    falsePremise: false, premises: [], uncertainty: 0.1,
  }, []);
}

test('三级手动提示需要另一名在线玩家确认，且每级只使用一次', async () => {
  const { service, room, host, guest } = await startedRoom();
  for (let level = 1; level <= 3; level += 1) {
    const requester = level % 2 ? host : guest;
    const confirmer = level % 2 ? guest : host;
    await service.requestHint(requester.id, `request-${level}`);
    await assert.rejects(service.confirmHint(requester.id, `self-${level}`), /另一位在线玩家/);
    await service.confirmHint(confirmer.id, `confirm-${level}`);
    assert.equal(room.hintRequest, null);
  }
  const hints = room.timeline.filter((event) => event.type === 'hint' && event.trigger === 'manual');
  assert.deepEqual(hints.map((hint) => hint.type === 'hint' && hint.level), [1, 2, 3]);
  await assert.rejects(service.requestHint(host.id, 'request-4'), /三级手动提示都已使用/);
});

test('自动阶段提示按有效回答去重，纠错追加记录而不改旧回答', async () => {
  const { service, room, host } = await startedRoom();
  for (const [index, factId] of ['ST-SEA.f03', 'ST-SEA.f05', 'ST-SEA.f01'].entries()) {
    const asked = await service.askQuestion(host.id, `ask-${index}`, `问题 ${index}`);
    await service.completeQuestion(room.code, asked.questionId, decision(asked.questionId, factId));
  }
  const automatic = room.timeline.filter((event) => event.type === 'hint' && event.trigger === 'auto');
  assert.equal(automatic.length, 1);
  assert.equal(automatic[0]?.type === 'hint' && automatic[0].level, 3);
  const asked = await service.askQuestion(host.id, 'challenge-question', '海难相关问题');
  await service.completeQuestion(room.code, asked.questionId, decision(asked.questionId, 'ST-SEA.f01'));
  const original = room.timeline.find((event) => event.type === 'answer' && event.questionId === asked.questionId);
  assert.equal(original?.type === 'answer' && original.text, '是。');
  await service.challengeAnswer(host.id, 'challenge-1', asked.questionId);
  const after = room.timeline.find((event) => event.type === 'answer' && event.questionId === asked.questionId);
  assert.equal(after?.type === 'answer' && after.text, '是。', '复核不能改写旧回答');
  assert.equal(room.timeline.filter((event) => event.type === 'challenge' && event.questionId === asked.questionId).length, 1);
  const correction = room.timeline.find((event) => event.type === 'correction' && event.questionId === asked.questionId);
  assert.equal(correction?.type === 'correction' && correction.status, 'confirmed');
});
