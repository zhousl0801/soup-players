// 截图用：补满 8 席，提名阶段
const q = s => document.querySelector(s);
q('#home-nick').value = '山林';
Actions['open-create']();
q('#cfg-nick').value = '山林';
Actions['create-confirm']();
Actions['sim-fill-eight']();
Actions['sim-peers-nominate']();
return { view: state.view, seats: document.querySelectorAll('.seat-card').length, players: allPlayers().length };
