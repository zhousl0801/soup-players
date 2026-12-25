// 窄屏探针：推理板为抽屉、汤面默认收起、无横向溢出；打开抽屉不压缩问答区
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);

state.view = 'game';
seedGame();
state.noodleExpanded = window.innerWidth >= 1000;
render();

const before = {
  width: window.innerWidth,
  asideHidden: !q('#board-aside'),
  drawerToggle: !!q('.board-drawer-toggle'),
  noodleCollapsed: q('.noodle-bar')?.classList.contains('collapsed'),
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  threadWidth: q('.thread-col')?.getBoundingClientRect().width
};

// 打开推理板抽屉
q('[data-action="open-board"]')?.click();
await sleep(100);
const drawer = q('#board-drawer');
const after = {
  drawerOpen: !!drawer,
  drawerWidth: drawer?.getBoundingClientRect().width,
  threadWidthAfter: q('.thread-col')?.getBoundingClientRect().width,
  mask: !!q('.drawer-mask')
};
// 关闭抽屉，回到原滚动位置
q('[data-action="close-drawer"]')?.click();
await sleep(100);
const closed = { drawerClosed: !q('#board-drawer'), asideHidden: !q('#board-aside') };

return { before, after, closed };
