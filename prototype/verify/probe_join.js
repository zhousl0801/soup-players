// 邀请码校验分支：不存在 / 已满 / 已开始 / 有效
return {
  bad: validateInvite('BAD999').reason,
  full: validateInvite('FULL01').reason,
  started: validateInvite('START22').reason,
  ok: validateInvite('7K4M2Q').ok
};
