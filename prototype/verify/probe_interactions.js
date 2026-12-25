// 问答分流与引擎：多前提拆分、故障重试、重复合并、关键词回答
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
state.view = 'game';
seedGame();
inputMode = 'question';
render();

// 1. 多前提问题 -> 请拆开问
q('#draft-input').value = '他是不是生了病而且是在餐厅里死的';
q('[data-action="send"]').click();
await sleep(1500);
const splitQ = [...state.messages].reverse().find(m => m.type === 'question');
const splitA = findAnswer(splitQ.qid);
const split = { status: splitQ.status, type: splitA ? splitA.answerType : null, text: splitA ? splitA.answerText : null, qid: splitQ.qid };

// 2. 故障问题重试 -> 沿用同一 questionId，恢复回答且不新增问题卡
const faultQ = state.messages.find(m => m.status === 'fault');
const faultQid = faultQ.qid;
q(`[data-action="retry-question"][data-id="${faultQ.id}"]`)?.click();
await sleep(1300);
const retried = state.messages.find(m => m.id === faultQ.id);
// 迟到 / 重复完成结果再次回调：不得改挂他问题，也不得生成第二条回答卡
answerQuestion(faultQid, retried.text);
const retryA = findAnswer(faultQid);
const retry = { status: retried.status, qid: retried.qid, sameQid: retried.qid === faultQid, attempts: retried.attempts, answer: retryA ? retryA.answerType : null, answerCount: state.messages.filter(m => m.type === 'answer' && m.qid === faultQid).length };

// 3. 重复问题合并：先问一个待答问题，再发相同文本
q('#draft-input').value = '他们曾经遇到过海难吗';
q('[data-action="send"]').click();
await sleep(300);
const beforeMergeQid = [...state.messages].reverse().find(m => m.type === 'question' && m.text === '他们曾经遇到过海难吗').qid;
q('#draft-input').value = '他们曾经遇到过海难吗';
q('[data-action="send"]').click();
const pending = state.messages.filter(m => m.type === 'question' && m.text === '他们曾经遇到过海难吗');
const merge = { count: pending.length, sameAsk: pending[0] ? pending[0].likes.length : 0, keptQid: pending[0] ? pending[0].qid : null, qidUnchanged: pending[0] ? pending[0].qid === beforeMergeQid : false };
await sleep(1500);
const seaQ = state.messages.find(m => m.text === '他们曾经遇到过海难吗');
const seaA = seaQ ? findAnswer(seaQ.qid) : null;
const answer = { answer: seaA ? seaA.answerType : null, qid: seaA ? seaA.qid : null, likers: seaQ ? likerNames(seaQ) : [] };

return { split, retry, merge, answer };
