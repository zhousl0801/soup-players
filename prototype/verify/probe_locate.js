// v0.4 验收 11：点击引用按 questionId 定位原问题；当前页签过滤了原问题时先切到“问答”页签，
// 再滚动并短暂高亮。
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);

state.view = 'game';
seedGame();
render();

const a = state.messages.find(m => m.type === 'answer');

// 先停在“讨论”页签（原问题与回答均被过滤），从这里触发定位
state.threadTab = 'discuss';
render();
locateQuestion(a.qid);
await sleep(250);

const el = q(`[data-qid="${a.qid}"]`);
return {
  qid: a.qid,
  tabAfter: state.threadTab,
  elementFound: !!el,
  highlighted: el ? el.classList.contains('highlight') : false,
  answerHead: document.querySelector(`[data-aid="${a.id}"] .msg-head`)?.textContent?.trim() || null
};
