// v0.9 验收 26：揭晓前他人草案与评分不可见，公共视图只有完成状态；缺交 0 分不参选
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };

state.view = 'game';
seedGame();
render();

// 预先放入其他玩家的私人草案（揭晓前不得出现在 DOM）
state.submissions['p2'] = { status: 'locked', draft: { event: '小汤私有草案·海难漂流', people: '同伴', motive: '愧疚', twist: '人肉反转' } };
state.submissions['p3'] = { status: 'skip', draft: { event: '阿洛私有草案·温情线', people: '', motive: '', twist: '' } };
state.submissions['p4'] = { status: 'empty', draft: { event: '北河私有草案·未提交', people: '', motive: '', twist: '' } };

clickA('open-draft');
// 我自己的草案先留空，输入一段只有我可见的文本
q('#df-event').value = '我的私有还原事件';
clickA('save-private');

const bodyText = document.body.innerText;
const myDraftValue = q('#df-event')?.value || '';
const othersSecrets = ['小汤私有草案·海难漂流', '阿洛私有草案·温情线', '北河私有草案·未提交', '人肉反转'];
const leaked = othersSecrets.filter(w => bodyText.includes(w));
const statusBadges = $$('.submit-badge').map(b => b.textContent.trim());

return {
  drawerOpen: !!q('.draft-drawer'),
  myDraftVisible: myDraftValue.includes('我的私有还原事件'),
  leaked,
  statusBadges,
  othersHaveNoDraftText: !bodyText.includes('小汤私有草案') && !bodyText.includes('阿洛私有草案') && !bodyText.includes('北河私有草案')
};
