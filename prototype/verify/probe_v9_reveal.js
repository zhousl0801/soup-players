// v0.9 验收 28/29/30：揭晓顺序（锁定→可跳过解说→汤底→评分积分）、减弱动效、积分跨轮保留、解散清空
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };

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
render();

const story = activeStory();
// 阶段 1：提交已锁定 + 解说；汤底尚未公开
const lockedBadge = !!q('.submit-badge.locked');
const introVisible = !!q('[data-step="intro"]');
const answerBeforeStory = document.body.innerText.includes(story.answer.slice(0, 12));
const skipBtn = !!q('[data-action="skip-intro"]');

// 跳过解说 → 阶段 2：完整汤底
clickA('skip-intro');
const stageAfterSkip = state.revealStage;
const storyVisible = !!q('[data-step="story"]');
const answerVisible = document.body.innerText.includes(story.answer.slice(0, 12));
const introGone = !q('[data-step="intro"]');

// 继续 → 阶段 3：评分与积分
clickA('next-step');
const stageScores = state.revealStage;
const championMarks = $$('.champion-mark').length;
const standRows = $$('.stand-row').length;
const awardLine = document.body.innerText.includes('主理人');
const winnerAvatarAnim = !!q('.score-card.champion .avatar.winner-anim');

// 减弱动效：取消位移，保留静态标记（toggle-motion 在菜单弹层内，直接调用动作）
Actions['toggle-motion']();
const motionClass = document.body.classList.contains('reduce-motion');
const winnerAnimGone = !q('.score-card.champion .avatar.winner-anim');
const staticMarkKept = !!q('.score-card.champion .champion-mark');

// 再来一局：保留成员 / 积分，清空候选、票、提交
const scoresBeforeAgain = { ...state.roomScores };
clickA('again');
const lobbyAfterAgain = state.view;
const candidatesCleared = state.candidates.length === 0;
const votesCleared = Object.keys(state.votes).length === 0;
const membersKept = allPlayers().length;
const scoresKeptAgain = JSON.stringify(state.roomScores) === JSON.stringify(scoresBeforeAgain);

// 解散清空积分
Actions['sim-dissolve']();
const dissolvedView = state.view;
const scoresClearedOnDissolve = Object.keys(state.roomScores).length === 0;

return {
  lockedBadge, introVisible, answerBeforeStory, skipBtn,
  stageAfterSkip, storyVisible, answerVisible, introGone,
  stageScores, championMarks, standRows, awardLine, winnerAvatarAnim,
  motionClass, winnerAnimGone, staticMarkKept,
  lobbyAfterAgain, candidatesCleared, votesCleared, membersKept, scoresKeptAgain,
  dissolvedView, scoresClearedOnDissolve,
  overflow: document.documentElement.scrollWidth - window.innerWidth
};
