// v0.9 验收 22/24：8 人入座与颜色不重复；平票只在并列中随机；全弃权从候选随机；无人提名从公开池随机
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };

q('#home-nick').value = '山林';
clickA('open-create');
q('#cfg-nick').value = '山林';
clickA('create-confirm');

// A. 补满 8 人
clickA('sim-fill-eight');
const occupiedA = $$('.seat-card[data-pid]');
const colorsA = occupiedA.map(c => c.querySelector('.color-dot')?.style.background);
const seatsA = allPlayers().map(p => p.seat).sort((a, b) => a - b);

// B. 八人提名（按 storyId 合并）
clickA('sim-peers-nominate');
const nominateMap = Object.fromEntries(state.candidates.map(c => [c.storyId, c.nominators.length]));

// C. 平票：SEA 3 票、LAMP 3 票、BALL 1 票、1 弃权 → 当选必在并列 {SEA, LAMP}
const tieMap = ['ST-SEA', 'ST-SEA', 'ST-LAMP', 'ST-LAMP', 'ST-LAMP', 'ST-BALL', 'abstain'];
state.players.forEach((p, i) => { state.votes[p.id] = tieMap[i] || 'abstain'; });
state.votes[state.me.id] = 'ST-SEA';
state.phase = 'vote';
const tieTally = tallyVotes();
const tieChosen = pickStoryId();

// D. 全弃权：候选仍在，当选必在候选集合
seedLobby();
state.candidates = [{ storyId: 'ST-SEA', nominators: ['p1'] }, { storyId: 'ST-LAMP', nominators: ['p2'] }];
allPlayers().forEach(p => { state.votes[p.id] = 'abstain'; });
const abstainChosen = pickStoryId();

// E. 无人提名：当选必在公开题库
seedLobby();
const poolIds = STORY_POOL.map(s => s.storyId);
const emptyChosen = pickStoryId();

return {
  eightOccupied: occupiedA.length,
  eightColorsUnique: colorsA.length === new Set(colorsA).size,
  eightSeats: seatsA,
  nominateMap,
  tieTally,
  tieChosen,
  tieInTop: ['ST-SEA', 'ST-LAMP'].includes(tieChosen),
  abstainChosen,
  abstainInCandidates: ['ST-SEA', 'ST-LAMP'].includes(abstainChosen),
  emptyChosen,
  emptyInPool: poolIds.includes(emptyChosen),
  overflow: document.documentElement.scrollWidth - window.innerWidth
};
