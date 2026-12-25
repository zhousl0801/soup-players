// 提示：发起 -> 第二名玩家同意 -> 公开；未同意前不可单人触发
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
state.view = 'game';
seedGame();
render();

q('[data-action="open-hint"]').click();
const before = { modal: !!q('.modal'), initiate: !!q('[data-action="initiate-hint"]') };
q('[data-action="initiate-hint"]').click();
await sleep(2600);
return {
  before,
  votes: state.hintVotes.length,
  public: state.hints[0].public,
  hintCount: state.counters.hints,
  systemMsg: state.messages.filter(m => m.type === 'system' && m.text.includes('提示')).map(m => m.text)
};
