// 个人提交抽屉：四段草案、线索引用、私人草稿 / 锁定 / 不提交按钮
const q = s => document.querySelector(s);
state.view = 'game';
seedGame();
render();
q('[data-action="open-draft"]').click();
return {
  drawer: !!q('.draft-drawer'),
  fields: ['#df-event', '#df-people', '#df-motive', '#df-twist'].map(f => !!q(f)),
  refs: state.clues.length,
  foot: [...document.querySelectorAll('.drawer-foot button')].map(b => b.textContent.trim())
};
