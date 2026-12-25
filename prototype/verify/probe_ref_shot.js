// 截图用：超长问题回答卡展开后滚动到可视区，使引用卡与回答类型同时入镜
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => document.querySelector(s);

state.view = 'game';
seedGame();
inputMode = 'question';
render();

const LONG_Q = '多年以前他在一场海难中流落海上的时候，曾经和他一同被困的同伴把自己身上的肉割下来一点点喂给他吃，多年之后他才在餐厅里喝到真正的海龟汤，一口下去味道和记忆里完全不同，这才意识到当年吃下去的根本不是海龟肉而是同伴的肉';

q('#draft-input').value = LONG_Q;
q('[data-action="send"]').click();
await sleep(1600);

const longQuestion = [...state.messages].reverse().find(m => m.type === 'question' && m.text === LONG_Q);
const a = findAnswer(longQuestion.qid);
q(`[data-aid="${a.id}"] [data-action="toggle-ref"]`).click();
await sleep(80);
const card = q(`[data-aid="${a.id}"]`);
card.scrollIntoView({ block: 'center' });
await sleep(120);

return { qid: longQuestion.qid, answerType: a.answerType, chars: LONG_Q.length };
