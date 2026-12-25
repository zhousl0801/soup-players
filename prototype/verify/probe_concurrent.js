// v0.4 验收 11：三人并发提问，AI 严格按 C/A/B 乱序完成；
// 逐张读取【渲染后的回答卡 DOM】，核对显示的 #Qn、提问者昵称、原问题全文与回答类型，
// 与状态中的原问题逐一比对（不自证）；关联不依赖回答顺序 / 数组位置 / DOM 相邻。
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

state.view = 'game';
seedGame();
inputMode = 'question';
render();

const before = state.messages.filter(m => m.type === 'question').length;
q('[data-action="open-menu"]')?.click();
q('[data-action="sim-concurrent"]')?.click();
await sleep(1700);

const qs = state.messages.filter(m => m.type === 'question').slice(before);
const concurrentQids = new Set(qs.map(x => x.qid));
const stateByQid = Object.fromEntries(qs.map(x => [x.qid, x]));

// 作者：A=p2 小汤，B=p3 阿洛，C=p4 北河；期望完成顺序 C -> A -> B
const expectedOrder = ['p4', 'p2', 'p3'];

// 从 DOM 逐张读取并发回答卡（不取用 state 回答对象）
const domCards = $$('.msg.answer').filter(c => concurrentQids.has(c.dataset.qid));

const domRefs = domCards.map(card => {
  const qid = card.dataset.qid;
  const headType = card.querySelector('.msg-type')?.textContent.trim() || '';
  const headQid = headType.replace(/^回答\s*/, '').replace(/^#/, '');
  const refFrom = card.querySelector('.ref-from')?.textContent.trim() || '';
  const nickname = refFrom.replace(/^引用\s*/, '').replace(/：\s*$/, '');
  const refText = card.querySelector('.ref-text')?.textContent.trim() || '';
  const quotedText = refText.replace(/^[^：]*：/, '').trim();
  const badge = card.querySelector('.answer-badge')?.textContent.trim() || '';
  return { cardQid: qid, headQid, nickname, quotedText, badge };
});

// DOM 显示值与状态原问题比对
const checks = domRefs.map(d => {
  const src = stateByQid[d.cardQid];
  const srcName = src ? playerById(src.author).name : null;
  return {
    qid: d.cardQid,
    headQidMatch: d.headQid === d.cardQid,
    nicknameMatch: d.nickname === srcName,
    textMatch: d.quotedText === (src ? src.text : null),
    badgeMatch: src ? findAnswer(src.qid).answerType === d.badge : false,
    author: src ? src.author : null,
    nickname: d.nickname,
    badge: d.badge
  };
});

// DOM 落卡顺序（文档顺序）对应作者
const domOrderAuthors = domRefs.map(d => stateByQid[d.cardQid]?.author);
const orderMatch = JSON.stringify(domOrderAuthors) === JSON.stringify(expectedOrder);

// 去重：每个 questionId 只允许一条回答卡
const dupAnswers = domCards.length - new Set(domCards.map(c => c.dataset.qid)).size;
const allMatch = checks.every(c => c.headQidMatch && c.nicknameMatch && c.textMatch && c.badgeMatch);

return {
  concurrentQuestions: qs.length,
  domAnswerCards: domCards.length,
  domOrderAuthors,
  orderMatch,
  checks,
  allMatch,
  dupAnswers,
  allAnswered: qs.every(x => x.status === 'answered')
};
