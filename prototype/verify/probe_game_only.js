// 仅进入对局（窄屏关闭态），用于布局截图
state.view = 'game';
seedGame();
state.noodleExpanded = window.innerWidth >= 1000;
state.drawer = null;
render();
return {
  view: state.view,
  drawer: state.drawer,
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  noodleText: document.querySelector('.noodle-text')?.textContent,
  collapsed: document.querySelector('.noodle-bar')?.classList.contains('collapsed'),
  brandNameDisplay: getComputedStyle(document.querySelector('.brand-name')).display,
  tagDisplay: getComputedStyle(document.querySelector('.tag')).display,
  topbarNowrap: getComputedStyle(document.querySelector('[data-action="open-draft"]')).whiteSpace
};
