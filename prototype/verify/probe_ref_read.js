// v0.4 验收 13：半屏（960 / 720）下【超长问题】引用两行折叠、可展开收起；
// 折叠时断言实际 scrollHeight > clientHeight（确实被截断），展开后完整原文可见，可再收起；
// 回答类型、提问者昵称、#Qn 编号可见，无横向溢出。
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

state.view = 'game';
seedGame();
inputMode = 'question';
render();

// 单前提超长问题（不含两个“吗”与并列连接词，避免触发拆分规则），中文明显超过两行
const LONG_Q = '多年以前他在一场海难中流落海上的时候，曾经和他一同被困的同伴把自己身上的肉割下来一点点喂给他吃，多年之后他才在餐厅里喝到真正的海龟汤，一口下去味道和记忆里完全不同，这才意识到当年吃下去的根本不是海龟肉而是同伴的肉';

q('#draft-input').value = LONG_Q;
q('[data-action="send"]').click();
await sleep(1600);

const longQuestion = [...state.messages].reverse().find(m => m.type === 'question' && m.text === LONG_Q);
const a = findAnswer(longQuestion.qid);
const card = q(`[data-aid="${a.id}"]`);
const refText = card.querySelector('.ref-text');

// 折叠态：class 为 collapsed，且内容高度确实被两行截断
const collapsedInit = refText.classList.contains('collapsed');
const collapsedOverflow = refText.scrollHeight - refText.clientHeight;

// 展开：完整原文应完整出现在引用文本中
card.querySelector('[data-action="toggle-ref"]').click();
await sleep(80);
const expandedEl = q(`[data-aid="${a.id}"] .ref-text`);
const expandedAfter = !expandedEl.classList.contains('collapsed');
const expandedFullText = expandedEl.textContent.replace(/^\s*引用\s*/, '').replace(/^[^：]*：/, '').trim();
const fullTextVisible = expandedFullText === LONG_Q;
const expandedOverflow = expandedEl.scrollHeight - expandedEl.clientHeight;

// 再收起
q(`[data-aid="${a.id}"] [data-action="toggle-ref"]`).click();
await sleep(80);
const collapsedAgain = q(`[data-aid="${a.id}"] .ref-text`).classList.contains('collapsed');

// 可见性：回答类型徽章、头部昵称/编号、问题卡 #Qn
const badge = card.querySelector('.answer-badge')?.textContent.trim();
const headType = card.querySelector('.msg-type')?.textContent.trim();
const refFrom = card.querySelector('.ref-from')?.textContent.trim();
const qidBadge = q(`[data-qid="${longQuestion.qid}"] .qid-badge`)?.textContent.trim();
const overflow = document.documentElement.scrollWidth - window.innerWidth;

return {
  width: window.innerWidth,
  questionChars: LONG_Q.length,
  collapsedInit,
  collapsedOverflow,            // >0 表示折叠时存在被截断的内容
  expandedAfter,
  expandedFullText,
  fullTextVisible,
  expandedOverflow,           // 展开后近似 0（无隐藏截断）
  collapsedAgain,
  answerBadge: badge,
  headType,
  refFrom,
  qidBadge,
  horizontalOverflow: overflow
};
