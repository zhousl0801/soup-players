// 截图用：C/A/B 全部完成且 toast 消失后，滚动到并发回答引用区域再截图
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

state.view = 'game';
seedGame();
inputMode = 'question';
render();

const seeded = new Set(state.messages.filter(m => m.type === 'question').map(m => m.qid));
q('[data-action="open-menu"]')?.click();
q('[data-action="sim-concurrent"]')?.click();
await sleep(2400); // 等待最后一张回答落卡且 toast（2200ms）消失

const concurrentCards = $$('.msg.answer').filter(c => !['Q12', 'Q17'].includes(c.dataset.qid));
if (concurrentCards[0]) concurrentCards[0].scrollIntoView({ block: 'start' });
await sleep(150);

return {
  concurrentAnswerCards: concurrentCards.length,
  qids: concurrentCards.map(c => c.dataset.qid),
  toastVisible: q('#toast')?.classList.contains('show')
};
