// 截图用：等待房提名阶段，默认 4 人入座、候选卡公开字段可见
const q = s => document.querySelector(s);
q('#home-nick').value = '山林';
Actions['open-create']();
q('#cfg-nick').value = '山林';
Actions['create-confirm']();
q('[data-action="nominate"][data-story="ST-SEA"]')?.click();
Actions['sim-peers-nominate']();
return { view: state.view, seats: document.querySelectorAll('.seat-card').length, candidates: state.candidates.length };
