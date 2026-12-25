// 异常状态：AI 故障条、短暂断线条、重连超时层、房间解散、房主移交
const q = s => document.querySelector(s);
state.view = 'game';
seedGame();

state.faultBanner = true;
render();
const fault = { bar: !!q('.fault-bar'), threadAlive: !!q('#draft-input') };

state.reconnect = 'brief';
render();
const brief = { banner: q('.banner')?.textContent };

state.reconnect = 'timeout';
render();
const timeout = { overlay: !!q('.reconnect-card'), retry: !!q('[data-action="retry-reconnect"]') };

state.reconnect = null; state.faultBanner = false;
const heir = state.players[0];
state.me.role = 'peer'; heir.role = 'host';
pushSystemMessage(`房主离开，房间移交给 ${heir.name}。`);
render();
const handover = { system: state.messages.filter(m => m.type === 'system').map(m => m.text), heir: heir.name };

go('dissolved');
const dissolved = { title: q('.result-title, .home-title')?.textContent };
return { fault, brief, timeout, handover, dissolved };
