// v0.9 验收 22/23/24/25：8 席桌凳、色板身份、2 人提名→合并→投票→锁定开局；候选 DOM 不泄露内部字段
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };

// 首页 → 创建房间
q('#home-nick').value = '山林';
clickA('open-create');
q('#cfg-nick').value = '山林';
clickA('create-confirm');

// 立即在等待房快照席位与颜色（之后会进入对局，DOM 不再保留席位卡）
const totalSeats = $$('.seat-card').length;
const occupied = $$('.seat-card[data-pid]');
const empty = $$('.seat-card.empty');
const seatNos = $$('.seat-card').map(c => c.dataset.seat);
const colors = occupied.map(c => c.querySelector('.color-dot')?.style.background);
const occupiedColorSet = new Set(colors);

// 候选 DOM 防剧透：正文不得出现汤底 / rubric 内部措辞
const lobbyText = document.body.innerText;
const leakWords = ['割下自己的肉', '人肉', 'rubric', 'F1', 'C1', '权重', '关键反转标记'];
const leaks = leakWords.filter(w => lobbyText.includes(w));

// 换色 / 改名：先选未占用的 c5（c1 我、c2 p2、c3 p3、c4 p4），再改名
clickA('open-identity');
const occupiedSwatch = q('[data-action="select-color"][data-color="c2"]');
const occupiedWasDisabled = occupiedSwatch?.classList.contains('disabled');
q('[data-action="select-color"][data-color="c5"]')?.click();
q('#id-nick').value = '山林改';
clickA('save-identity');

// 提名：我提名 ST-SEA；模拟其余在线玩家提名（p2→ST-SEA 合并，p3→ST-LAMP）
q('[data-action="nominate"][data-story="ST-SEA"]')?.click();
clickA('sim-peers-nominate');
const seaCand = state.candidates.find(c => c.storyId === 'ST-SEA');
const lampCand = state.candidates.find(c => c.storyId === 'ST-LAMP');

// 房主开始投票（在线 ≥2）
const onlineCount = onlinePlayers().length;
clickA('start-vote');
const phaseAfterStartVote = state.phase;

// 我投 ST-SEA；模拟其余玩家按各自提名投票
clickA('sim-peers-vote');
q('[data-action="vote"][data-story="ST-SEA"]')?.click();
const tally = tallyVotes();

// 锁定开局
clickA('start-game');
const locked = state.lockedStory;

return {
  view: state.view,
  totalSeats,
  occupiedSeats: occupied.length,
  emptySeats: empty.length,
  emptyText: empty.map(e => e.innerText.replace(/\s+/g, ' ').trim()),
  seatNumbers: seatNos,
  colorsUnique: colors.length === occupiedColorSet.size,
  playerColorCount: occupiedColorSet.size,
  meName: state.me.name,
  meColor: state.me.color,
  occupiedColorDisabled: occupiedWasDisabled,
  onlineCount,
  seaNominators: seaCand ? seaCand.nominators : null,
  lampNominators: lampCand ? lampCand.nominators : null,
  phaseAfterStartVote,
  tally,
  lockedStoryId: locked?.storyId || null,
  lockedVersions: locked?.versions || null,
  leaks,
  overflow: document.documentElement.scrollWidth - window.innerWidth
};
