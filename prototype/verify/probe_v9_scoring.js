// v0.9 验收 27：确定性评分、缺交 0 不参选、同分先比核心因果再比关键反转、仍同则并列 +1
const story = STORY_POOL[0];

function mk(event, people, motive, twist) { return { event, people, motive, twist, refs: [] }; }

const strong = mk('海难被困海上', '同伴队友', '愧疚自责', '人肉 味道不一样 结束自己');
const partialB = mk('海难 同伴', '', '人肉', '味道不一样');
const partialA = mk('海难 同伴', '', '', '愧疚');
const skipDraft = mk('', '', '', '');

// 确定性：同一输入同一版本两次评分一致
const s1 = scoreSubmission(story, strong);
const s2 = scoreSubmission(story, strong);

const rows = [
  { pid: 'p1', name: '山林', color: 'c1', seat: 1, score: s1.score, coreCausal: s1.coreCausal, reverse: s1.reverse, eligible: true },
  { pid: 'p2', name: '小汤', color: 'c2', seat: 2, score: scoreSubmission(story, partialB).score, coreCausal: scoreSubmission(story, partialB).coreCausal, reverse: scoreSubmission(story, partialB).reverse, eligible: true },
  { pid: 'p3', name: '阿洛', color: 'c3', seat: 3, score: scoreSubmission(story, partialA).score, coreCausal: scoreSubmission(story, partialA).coreCausal, reverse: scoreSubmission(story, partialA).reverse, eligible: true }
];
const ranked = rankRows(rows).map(r => r.pid);

// 同分打破规则：构造 4 行
const tieRows = [
  { pid: 't1', name: 'T1', color: 'c1', seat: 1, score: 80, coreCausal: 1, reverse: 0.5 },
  { pid: 't2', name: 'T2', color: 'c2', seat: 2, score: 80, coreCausal: 1, reverse: 0.2 },
  { pid: 't3', name: 'T3', color: 'c3', seat: 3, score: 80, coreCausal: 0.8, reverse: 1 },
  { pid: 't4', name: 'T4', color: 'c4', seat: 4, score: 80, coreCausal: 1, reverse: 0.5 }
];
const tieRanked = rankRows(tieRows).map(r => r.pid);

// computeResult 端到端：缺交 / 跳过 0 分不参选；赢家 +1；全 0 无赢家
state.view = 'game';
seedGame();
state.submissions = {
  p1: { status: 'locked', draft: strong },
  p2: { status: 'locked', draft: partialB },
  p3: { status: 'skip', draft: skipDraft },
  p4: { status: 'missing', draft: skipDraft }
};
computeResult();
const resultRows = state.result.rows.map(r => ({ pid: r.pid, score: r.score, eligible: r.eligible, status: r.status, coreCausal: r.coreCausal, reverse: r.reverse }));
const winners = state.result.winners.slice();
const winnerScores = winners.map(w => state.roomScores[w] || 0);

// 全 0：无获胜者
state.submissions = {
  p1: { status: 'skip', draft: skipDraft },
  p2: { status: 'missing', draft: skipDraft }
};
computeResult();
const noWinner = state.result.winners.length === 0;

return {
  strongScore: s1.score,
  deterministic: JSON.stringify(s1) === JSON.stringify(s2),
  ranked,
  topIsStrong: ranked[0] === 'p1',
  tieRanked,
  tieOrderCoreThenReverse: tieRanked.indexOf('t1') < tieRanked.indexOf('t2') && tieRanked.indexOf('t1') < tieRanked.indexOf('t3'),
  tiePair: tieRanked.slice(0, 2).sort().join(','),
  resultRows,
  winners,
  winnerScores,
  skipZero: resultRows.find(r => r.pid === 'p3').score === 0 && !resultRows.find(r => r.pid === 'p3').eligible,
  missingZero: resultRows.find(r => r.pid === 'p4').score === 0 && !resultRows.find(r => r.pid === 'p4').eligible,
  noWinnerAllZero: noWinner
};
