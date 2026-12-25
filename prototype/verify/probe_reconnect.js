// v0.4 验收 12：模拟重连从房间快照重建 questionId、原文、同问者、回答引用与线索同源；
// 清空内存后由快照恢复，验证关联不依赖 DOM 或数组位置。
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);

state.view = 'game';
seedGame();
inputMode = 'question';
render();

// 新增一条提问并等待回答
q('#draft-input').value = '他们曾经在海上遇难过吗';
q('[data-action="send"]').click();
await sleep(1600);
const added = [...state.messages].reverse().find(m => m.type === 'question');

// 同问 + 记为线索
q(`[data-action="same-ask"][data-id="${added.id}"]`)?.click();
q(`[data-action="to-clue"][data-id="${added.id}"]`)?.click();
q('#clue-title').value = '海上遇难';
q('[data-action="confirm-clue"]').click();

// 拍照快照；随后清空内存，模拟断线后从房间状态重建
takeSnapshot();
state.messages = [];
state.clues = [];
state.hypotheses = [];
restoreSnapshot();
render();

const q2 = findQuestion(added.qid);
const a2 = findAnswer(added.qid);
const c2 = state.clues.find(c => c.qid === added.qid);

return {
  restoredQuestion: !!q2,
  restoredAnswer: !!a2,
  qid: q2 ? q2.qid : null,
  text: q2 ? q2.text : null,
  likes: q2 ? q2.likes : [],
  answerQid: a2 ? a2.qid : null,
  answerType: a2 ? a2.answerType : null,
  answerRefsSameQid: !!a2 && a2.qid === added.qid,
  clueQid: c2 ? c2.qid : null,
  clueTitle: c2 ? c2.title : null,
  questionCount: state.messages.filter(m => m.type === 'question').length,
  answerCount: state.messages.filter(m => m.type === 'answer').length
};
