import assert from 'node:assert/strict';
import test from 'node:test';
import { adjudicate } from '../src/server/ai/adjudicator';
import { STORIES } from '../src/server/content';
import { MemoryRoomRepository } from '../src/server/repository';
import { RoomService } from '../src/server/room-service';
import { precisionForAttempts } from '../src/server/scoring';

const story = STORIES[0]!;

async function startedRoom(extraGuests = 1) {
  const service = new RoomService(new MemoryRoomRepository(), () => 0);
  const { room, player: host } = await service.create('房主', 'h');
  const guests = [];
  for (let i = 1; i <= extraGuests; i += 1) {
    const joined = await service.join(room.code, `访客${i}`, `g${i}`);
    guests.push(joined.player);
  }
  await service.nominate(host.id, 'n1', story.storyId);
  if (guests[0]) await service.nominate(guests[0].id, 'n2', story.storyId);
  await service.startVote(host.id, 'v1');
  await service.startGame(host.id, 'g1');
  return { service, room, host, guest: guests[0]!, guests };
}

function decision(questionId: string, factId: string) {
  return adjudicate(story, questionId, {
    subQuestions: ['问题'], candidateFactIds: [factId], polarity: 'affirmative', compound: false,
    falsePremise: false, premises: [], uncertainty: 0.1,
  }, []);
}

test('三级提示按在线人数自适应共识，每级只使用一次且不再自动触发提示', async () => {
  const { service, room, host, guest } = await startedRoom(1);

  // 连答 3 条有效事实也不会自动弹出任何提示
  for (const [index, factId] of ['ST-SEA.f03', 'ST-SEA.f05', 'ST-SEA.f01'].entries()) {
    const asked = await service.askQuestion(host.id, `ask-${index}`, `问题 ${index}`);
    await service.completeQuestion(room.code, asked.questionId, decision(asked.questionId, factId));
  }
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 0);

  // 2 人局：对方反对会因不可能达标而自动取消
  await service.requestHint(host.id, 'req-reject', { focus: 'people' });
  assert.equal(room.hintRequest?.status, 'voting');
  await service.rejectHint(guest.id, 'rej-1');
  assert.equal(room.hintRequest, null);
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 0);

  // 2 人局：3 级手动提示依次通过，第 4 次被拒绝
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
  await assert.rejects(service.requestHint(host.id, 'request-4'), /三级提示都已使用/);
});

test('智能跳级兜底跳过已问出事实的里程碑，且 5 人局按过半数投票决定（反对票不直接一票否决）', async () => {
  const { service, room, host, guests } = await startedRoom(4); // 共 5 人，过半需 3 票

  // 先问出 M1 所需事实 ST-SEA.f01
  const q1 = await service.askQuestion(host.id, 'ask-m1', '多年前有海难吗？');
  await service.completeQuestion(room.code, q1.questionId, decision(q1.questionId, 'ST-SEA.f01'));

  // 房主发起（1/3），访客1反对（剩余最多 4 票仍可能达标，不取消）
  await service.requestHint(host.id, 'req-5p');
  await service.rejectHint(guests[0]!.id, 'rej-5p-1');
  assert.ok(room.hintRequest, '1 人反对不应在 5 人局直接否决');

  // 访客2同意（2/3），仍未达标；访客3同意（3/3）达标，且智能跳过 M1 给出 M2
  await service.confirmHint(guests[1]!.id, 'ok-5p-1');
  assert.ok(room.hintRequest);
  const finalOutcome = await service.confirmHint(guests[2]!.id, 'ok-5p-2');
  assert.equal(finalOutcome.approved, true);
  assert.equal(room.hintRequest, null);
  const firstHint = room.timeline.find((event) => event.type === 'hint');
  assert.equal(firstHint?.type === 'hint' && firstHint.text, story.milestones[1]!.guide);

  // 再次发起，3 人反对（5 - 3 = 2 < 3）时自动取消
  await service.requestHint(host.id, 'req-5p-2');
  await service.rejectHint(guests[0]!.id, 'rej2-1');
  await service.rejectHint(guests[1]!.id, 'rej2-2');
  assert.ok(room.hintRequest);
  await service.rejectHint(guests[2]!.id, 'rej2-3');
  assert.equal(room.hintRequest, null);
});

test('1 人在线时可直接获取提示不死锁，且每用 1 次提示扣 5 分精准分', async () => {
  assert.equal(precisionForAttempts(1, 0), 100);
  assert.equal(precisionForAttempts(1, 1), 95);
  assert.equal(precisionForAttempts(1, 2), 90);
  assert.equal(precisionForAttempts(1, 3), 85);
  assert.equal(precisionForAttempts(2, 1), 85);
  assert.equal(precisionForAttempts(5, 3), 50);

  const { service, room, host, guest } = await startedRoom(1);
  // 访客断线，仅剩房主 1 人在线
  await service.disconnect(guest.id, guest.connectionId!);
  const outcome = await service.requestHint(host.id, 'solo-hint', { focus: 'motive' });
  assert.equal(outcome.approved, true);
  assert.equal(room.hintRequest, null);
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 1);

  // 房主提交满分答案并揭晓，验证精准分扣 5 分（95 分）与 hintCount=1
  await service.lockSubmission(host.id, 'lock-1', {
    event: '多年前海难后吃了同伴的肉，如今味道不同',
    people: '同伴',
    motive: '愧疚',
    twist: '人肉',
  });
  await service.reveal(host.id, 'rev-1');
  assert.equal(room.result?.hintCount, 1);
  const hostRow = room.result?.rows.find((row) => row.playerId === host.id);
  assert.equal(hostRow?.contentScore, 100);
  assert.equal(hostRow?.precisionScore, 95);
  assert.equal(hostRow?.score, 95);
});

test('复核追加记录而不改旧回答，也不触发自动提示', async () => {
  const { service, room, host } = await startedRoom(1);
  const asked = await service.askQuestion(host.id, 'challenge-question', '海难相关问题');
  await service.completeQuestion(room.code, asked.questionId, decision(asked.questionId, 'ST-SEA.f01'));
  const original = room.timeline.find((event) => event.type === 'answer' && event.questionId === asked.questionId);
  assert.equal(original?.type === 'answer' && original.text, '是。');
  await service.challengeAnswer(host.id, 'challenge-1', asked.questionId);
  const after = room.timeline.find((event) => event.type === 'answer' && event.questionId === asked.questionId);
  assert.equal(after?.type === 'answer' && after.text, '是。', '复核不能改写旧回答');
  assert.equal(room.timeline.filter((event) => event.type === 'hint').length, 0);
  const correction = room.timeline.find((event) => event.type === 'correction' && event.questionId === asked.questionId);
  assert.equal(correction?.type === 'correction' && correction.status, 'confirmed');
});
