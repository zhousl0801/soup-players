// 布局探针：进入对局，记录宽屏双栏关键元素
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };

state.view = 'game';
seedGame();
state.noodleExpanded = window.innerWidth >= 1000;
render();

const probe = {
  view: state.view,
  width: window.innerWidth,
  boardAsideVisible: !!q('#board-aside'),
  drawerToggleVisible: !!q('.board-drawer-toggle'),
  noodleCollapsed: q('.noodle-bar')?.classList.contains('collapsed'),
  threadTabs: qa('.thread-tab').map(b => b.textContent.trim()),
  inputModeLabel: q('#mode-label')?.textContent,
  clueCount: state.clues.length,
  hypCount: state.hypotheses.length,
  messages: state.messages.length,
  horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth
};
function qa(s) { return [...document.querySelectorAll(s)]; }
return probe;
