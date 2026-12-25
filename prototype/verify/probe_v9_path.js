// v0.9 核心路径：创建 → 提名/投票开局 → 讨论/提问分流 → 同问/记线索 → 个人锁定提交 → 揭晓 → 再来一局保留积分
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);
const clickA = a => { const el = q(`[data-action="${a}"]`); if (el) el.click(); return !!el; };
const probe = {};

// 1. 创建房间
q('#home-nick').value = '山林';
clickA('open-create');
q('#cfg-nick').value = '山林';
clickA('create-confirm');
probe.afterCreate = state.view;

// 2. 提名 → 投票 → 锁定开局
q('[data-action="nominate"][data-story="ST-SEA"]')?.click();
clickA('sim-peers-nominate');
clickA('start-vote');
clickA('sim-peers-vote');
q('[data-action="vote"][data-story="ST-SEA"]')?.click();
clickA('start-game');
probe.afterStart = state.view;
probe.lockedStory = state.lockedStory?.storyId;

// 3. 讨论（不触发 AI）
q('#draft-input').value = '先整理一下时间线';
clickA('send');
probe.discussAdded = state.messages.some(m => m.type === 'discuss' && m.text === '先整理一下时间线');

// 4. 正式提问
clickA('switch-mode');
q('#draft-input').value = '他们曾经在海上遇难过吗';
clickA('send');
await sleep(1600);
const lastQ = [...state.messages].reverse().find(m => m.type === 'question');
probe.answered = lastQ?.status === 'answered';
probe.lastAnswer = lastQ ? findAnswer(lastQ.qid)?.answerType : null;

// 5. 同问 + 记为线索
q(`[data-action="same-ask"][data-id="${lastQ.id}"]`)?.click();
probe.sameAsk = lastQ.likes.length;
q(`[data-action="to-clue"][data-id="${lastQ.id}"]`)?.click();
q('#clue-title').value = '海上遇难';
clickA('confirm-clue');
probe.clueCount = state.clues.length;
probe.clueQid = state.clues[state.clues.length - 1]?.qid;

// 6. 我锁定提交；其余在线玩家分别锁定 / 弃权
clickA('open-draft');
q('#df-event').value = '海难被困海上';
q('#df-people').value = '同伴队友';
q('#df-motive').value = '愧疚自责';
q('#df-twist').value = '人肉 味道不一样 结束自己';
clickA('submit-lock');
state.submissions['p2'] = { status: 'locked', draft: { event: '海难 同伴', people: '', motive: '人肉', twist: '味道不一样', refs: [] } };
state.submissions['p3'] = { status: 'skip', draft: { event: '', people: '', motive: '', twist: '', refs: [] } };
mountDraftDrawer();

// 7. 房主揭晓，推进到评分积分阶段
clickA('reveal-result');
probe.afterReveal = state.view;
Actions['next-step']();
Actions['next-step']();
probe.winners = state.result?.winners || [];
probe.standRows = document.querySelectorAll('.stand-row').length;

// 8. 再来一局：成员与积分保留，候选/票清空
const scoreBefore = { ...state.roomScores };
clickA('again');
probe.afterAgain = state.view;
probe.membersKept = allPlayers().length;
probe.clearedCandidates = state.candidates.length === 0;
probe.scoresKept = JSON.stringify(state.roomScores) === JSON.stringify(scoreBefore);

return probe;
