// 当前视图基线：视口尺寸、横向溢出、裂图
return {
  view: state.view,
  width: window.innerWidth,
  height: window.innerHeight,
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  images: document.querySelectorAll('img').length
};
