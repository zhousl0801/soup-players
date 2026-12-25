// 截图用：揭晓到评分与积分阶段，含冠军标记、逐项依据与房间累计分
const q = s => document.querySelector(s);
state.view = 'game';
seedGame();
const strong = { event: '海难被困海上', people: '同伴队友', motive: '愧疚自责', twist: '人肉 味道不一样 结束自己', refs: [] };
const partial = { event: '海难 同伴', people: '', motive: '人肉', twist: '味道不一样', refs: [] };
state.submissions = {
  p1: { status: 'locked', draft: strong },
  p2: { status: 'locked', draft: partial },
  p3: { status: 'skip', draft: { event: '', people: '', motive: '', twist: '', refs: [] } },
  p4: { status: 'missing', draft: { event: '', people: '', motive: '', twist: '', refs: [] } }
};
computeResult();
state.view = 'result';
state.revealStage = 'scores';
render();
return { view: state.view, winners: state.result.winners, rows: state.result.rows.length };
