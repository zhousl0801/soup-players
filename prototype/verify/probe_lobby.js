// 进入等待房间，记录玩家与开始条件
const q = s => document.querySelector(s);
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };

q('#home-nick').value = '山林';
clickA('open-create');
q('#cfg-nick').value = '山林';
clickA('create-confirm');

return {
  view: state.view,
  code: state.room.code,
  players: state.players.length + 1,
  host: state.me.role,
  ready: state.me.ready,
  startBtnDisabled: q('[data-action="start-game"]')?.disabled,
  playerRows: document.querySelectorAll('.player-row').length,
  settings: [...document.querySelectorAll('.setting-row .k')].map(k => k.textContent),
  overflow: document.documentElement.scrollWidth - window.innerWidth
};
