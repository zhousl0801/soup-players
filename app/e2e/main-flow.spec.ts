import { expect, test, type Page } from '@playwright/test';

async function fillAccess(page: Page, nickname: string): Promise<void> {
  await page.getByLabel('昵称').fill(nickname);
  const accessInput = page.getByLabel('访问口令');
  await expect(accessInput).toBeVisible();
  await accessInput.fill('e2e-internal-code');
}

function topicCard(page: Page, title: string) {
  return page.locator('.topic-card').filter({ hasText: title });
}

test('双客户端完整对局、Claude 客户端界面、头像颜色、分类筛选、固顶案情、通知红点与解散清理', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  const errors: string[] = [];
  host.on('pageerror', (error) => errors.push(error.message));
  guest.on('pageerror', (error) => errors.push(error.message));
  try {
    await host.goto('/');
    await expect(host).toHaveTitle('Claude');
    const favicon = await host.locator('link[rel="icon"]').getAttribute('href');
    expect(favicon).toContain('data:image/svg+xml');
    expect(favicon).toContain('%23D97757');
    await expect(host.locator('.home-greeting')).toContainText('你好，今天聊点什么？');
    await expect(host.locator('.home-greeting .claude-mark path')).toHaveAttribute('fill', '#D97757');
    await expect(host.locator('.sidebar-brand .claude-mark path')).toHaveAttribute('fill', '#D97757');
    await expect(host.locator('body')).not.toContainText('汤局');
    await expect(host.locator('body')).not.toContainText('一碗汤');
    await expect(host.locator('.motion-toggle')).toHaveCount(0);

    // Home settings modal: 16 avatar colors without "Claude 头像颜色" / "Claude 头像 · " labels
    await host.getByRole('button', { name: '个人设置' }).click();
    await expect(host.locator('.settings-modal')).toBeVisible();
    await expect(host.locator('.settings-modal')).not.toContainText('减弱动效');
    await expect(host.locator('.settings-modal')).not.toContainText('Claude 头像颜色');
    await expect(host.locator('.settings-modal')).not.toContainText('Claude 头像 · ');
    await expect(host.locator('.settings-modal').getByLabel('昵称')).toBeVisible();
    await expect(host.locator('.swatches button')).toHaveCount(16);
    await expect(host.getByRole('group', { name: '头像颜色' })).toBeVisible();
    await expect(host.locator('.swatches').getByRole('button', { name: '靛蓝' })).toBeVisible();
    await expect(host.locator('.swatches').getByRole('button', { name: '墨青' })).toBeVisible();
    await host.locator('.swatches').getByRole('button', { name: '雾蓝' }).click();
    await host.locator('.settings-modal').getByRole('button', { name: '保存' }).click();
    expect(await host.evaluate(() => localStorage.getItem('soup:color'))).toBe('c3');

    await fillAccess(host, '浏览器房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');
    await expect(host.locator('.sidebar-new-chat')).toHaveCount(0);
    await expect(host.getByRole('button', { name: '新建会话' })).toHaveCount(0);
    await expect(host.getByRole('button', { name: '离开会话' })).toBeVisible();
    await expect(host.locator('.sidebar-member-item')).toHaveCount(1);
    await expect(host.locator('.sidebar-member-item .member-avatar svg path').first()).toHaveAttribute('fill', '#6E7F96');
    await expect(host.locator('.seat-card')).toHaveCount(0);
    await expect(host.getByRole('button', { name: '准备' })).toHaveCount(0);
    await expect(host.getByRole('button', { name: '随机开始' })).toBeDisabled();

    await guest.goto(host.url());
    await expect(guest.getByRole('tab', { name: '加入会话' })).toHaveAttribute('aria-selected', 'true');
    await fillAccess(guest, '浏览器访客');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(guest.locator('.sidebar-members')).toContainText('成员 2/8');
    await expect(host.locator('.sidebar-members')).toContainText('成员 2/8');
    await expect(host.locator('.sidebar-member-list')).toContainText('浏览器访客');

    // Lobby grid, difficulty + secondary theme filtering, and recommendation sorting
    const displayMode = await host.locator('.topic-grid').evaluate((el) => getComputedStyle(el).display);
    expect(displayMode).toBe('grid');
    await host.getByRole('group', { name: '按难度筛选' }).getByRole('button', { name: /困难/ }).click();
    await expect(host.getByRole('group', { name: '按分类筛选' })).toBeVisible();
    const hardMetas = await host.locator('.topic-card .topic-meta').allTextContents();
    expect(hardMetas.length).toBeGreaterThan(0);
    for (const meta of hardMetas) expect(meta).toContain('困难');
    await host.getByRole('group', { name: '按分类筛选' }).getByRole('button', { name: /悬疑/ }).click();
    const hardMysteryMetas = await host.locator('.topic-card .topic-meta').allTextContents();
    for (const meta of hardMysteryMetas) expect(meta).toContain('困难 · 悬疑');
    await host.getByRole('group', { name: '按难度筛选' }).getByRole('button', { name: /全部/ }).click();

    const searchInput = host.getByLabel('搜索话题');
    await searchInput.fill('外婆');
    await host.getByRole('button', { name: '清除搜索' }).click();
    await expect(searchInput).toHaveValue('');
    await expect(searchInput).toBeFocused();

    await topicCard(host, '外婆的苹果').getByRole('button', { name: '推荐', exact: true }).click();
    await topicCard(guest, '外婆的苹果').getByRole('button', { name: '推荐', exact: true }).click();
    await expect(host.locator('.topic-card').first()).toContainText('外婆的苹果');
    await expect(host.locator('.topic-card').first().locator('.topic-rec-badge')).toContainText('2 人推荐');

    // In lobby settings, color already used by guest (c1) is disabled
    await host.getByRole('button', { name: '个人设置' }).click();
    await expect(host.locator('.swatches').getByRole('button', { name: /苔绿/ })).toBeDisabled();
    await host.keyboard.press('Escape');

    await topicCard(host, '餐厅里的海龟汤').getByRole('button', { name: '开始', exact: true }).click();
    await expect(host.locator('.case-pinned')).toBeVisible();
    await expect(host.locator('.case-pinned')).toContainText('男子走进一家餐厅');
    await expect(guest.locator('.case-pinned')).toContainText('男子走进一家餐厅');
    await expect(host.locator('.case-pinned .claude-mark path')).toHaveAttribute('fill', '#1F1E1D');
    await expect(host.locator('.msg-opening')).toHaveCount(0);
    await expect(host.locator('.msg-system')).toHaveCount(0);
    await expect(host.locator('.sidebar-new-chat')).toHaveCount(0);
    await expect(host.locator('.clue-drawer')).toHaveCount(0);

    // Collapsible pinned case bar
    const titleToggle = host.getByRole('button', { name: '餐厅里的海龟汤' });
    await titleToggle.click();
    await expect(host.locator('.case-pinned')).toHaveCount(0);
    await titleToggle.click();
    await expect(host.locator('.case-pinned')).toContainText('男子走进一家餐厅');

    // Submission tray opens below composer without blocking chat stream; single input, no draft/skip buttons, local draft persistence & Escape close
    const submissionTrigger = host.getByRole('button', { name: /提交答案/ });
    await submissionTrigger.focus();
    await host.keyboard.press('Enter');
    await expect(host.getByRole('button', { name: '关闭提交答案' })).toBeFocused();
    await expect(host.locator('.drawer-mask')).toHaveCount(0);
    const composerBox = await host.locator('.claude-composer').boundingBox();
    const submissionTrayBox = await host.locator('.submission-drawer').boundingBox();
    expect(composerBox && submissionTrayBox).toBeTruthy();
    expect(submissionTrayBox!.y).toBeGreaterThanOrEqual(composerBox!.y + composerBox!.height - 2);
    await expect(host.locator('.chat-scroll')).toBeVisible();
    await expect(host.locator('.submission-drawer')).not.toContainText('暂存草稿');
    await expect(host.locator('.submission-drawer').getByRole('button', { name: '跳过', exact: true })).toHaveCount(0);
    await expect(host.locator('.submission-drawer textarea')).toHaveCount(1);
    await host.getByRole('textbox', { name: '你的推理答案' }).fill('临时本地草稿');
    await host.keyboard.press('Escape');
    await expect(host.locator('.submission-drawer')).toHaveCount(0);
    await expect(submissionTrigger).toBeFocused();
    await submissionTrigger.click();
    await expect(host.getByRole('textbox', { name: '你的推理答案' })).toHaveValue('临时本地草稿');
    await host.reload();
    await expect(host.locator('.case-pinned')).toBeVisible();
    await host.getByRole('button', { name: /提交答案/ }).click();
    await expect(host.getByRole('textbox', { name: '你的推理答案' })).toHaveValue('临时本地草稿');
    await host.keyboard.press('Escape');

    // Default send mode is question; user messages display colored Claude avatars & host replies are black
    await expect(host.getByRole('button', { name: '提问', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await host.getByRole('textbox', { name: '输入消息' }).fill('多年前有海难吗？');
    await host.getByRole('button', { name: '发送', exact: true }).click();
    await expect(host.locator('.msg-user-row .msg-user-avatar svg path').first()).toHaveAttribute('fill', '#6E7F96');
    await expect(host.locator('.msg-assistant-text')).toContainText('是。');
    await expect(host.locator('.msg-assistant .msg-avatar-col .claude-mark path')).toHaveAttribute('fill', '#1F1E1D');
    await expect(guest.locator('.msg-assistant-text')).toContainText('是。');

    // Discussion message also renders speaker avatar
    await guest.getByRole('button', { name: '讨论', exact: true }).click();
    await guest.getByRole('textbox', { name: '输入消息' }).fill('感觉和时间线有关');
    await guest.getByRole('button', { name: '发送', exact: true }).click();
    await expect(host.locator('.msg-user-bubble.discussion')).toContainText('感觉和时间线有关');
    await expect(host.locator('.msg-user-row').filter({ hasText: '感觉和时间线有关' }).locator('.msg-user-avatar svg path')).toHaveAttribute('fill', '#7C8B74');

    // Hint focus popover & confirmation banner; smart fallback skips already-covered M1 and gives M2
    await expect(host.locator('.hint-banner')).toHaveCount(0);
    await host.getByRole('button', { name: '提示 0/3' }).click();
    const hintDialog = host.getByRole('dialog', { name: '发起提示' });
    await expect(hintDialog).toBeVisible();
    await expect(hintDialog).toContainText('精准分 -5');
    await hintDialog.getByRole('button', { name: '发起提示' }).click();
    await expect(guest.locator('.hint-banner')).toBeVisible();
    await expect(guest.locator('.hint-banner')).toContainText('1/2 人同意');
    await guest.getByRole('button', { name: '确认提示' }).click();
    await expect(host.locator('.msg-hint-card')).toContainText('把过去的人物关系与这次用餐的经历分开提问。');
    await expect(host.locator('.msg-hint-card .claude-mark path')).toHaveAttribute('fill', '#1F1E1D');
    await expect(host.locator('.msg-hint-card')).not.toContainText('汤面');

    // Challenge does not overwrite original answer; marking a fact shows original question, disables duplicate button, and does not light own clue dot
    await host.getByRole('button', { name: '复核', exact: true }).click();
    await expect(host.locator('.chat-stream')).toContainText('复核完成，原回答不变。');
    await host.getByRole('button', { name: '记为线索' }).click();
    await expect(host.getByRole('button', { name: '已记为线索' })).toBeDisabled();
    await expect(host.getByTestId('clue-notify-dot')).toHaveCount(0);
    await expect(host.getByTestId('submit-notify-dot')).toHaveCount(0);
    await expect(guest.getByTestId('clue-notify-dot')).toBeVisible();
    const clueTrigger = host.getByRole('button', { name: /线索 1/ });
    await clueTrigger.focus();
    await host.keyboard.press('Enter');
    await expect(host.locator('.clue-drawer')).toContainText('#Q1 多年前有海难吗？ → 是。');
    await expect(host.locator('.clue-drawer .clue-item').first()).toContainText('浏览器房主');
    await expect(host.locator('.clue-drawer .clue-item .member-avatar').first()).toBeVisible();
    await expect(host.locator('.clue-drawer .clue-source-btn').first()).toContainText('#Q1');
    await expect(host.locator('.clue-drawer select')).toHaveCount(0);
    await expect(host.getByRole('group', { name: '线索分类' }).locator('button')).toHaveCount(6);
    await expect(host.getByRole('button', { name: '关闭线索' })).toBeFocused();
    await expect(host.locator('.drawer-mask')).toHaveCount(0);
    const clueTrayBox = await host.locator('.clue-drawer').boundingBox();
    const composerBoxForClue = await host.locator('.claude-composer').boundingBox();
    expect(clueTrayBox && composerBoxForClue).toBeTruthy();
    expect(clueTrayBox!.y).toBeGreaterThanOrEqual(composerBoxForClue!.y + composerBoxForClue!.height - 2);
    await host.keyboard.press('Escape');
    await expect(host.locator('.clue-drawer')).toHaveCount(0);
    await expect(clueTrigger).toBeFocused();

    // Own answered question hides "同问" button
    const hostQuestion = host.locator('.msg-user-row').filter({ hasText: '多年前有海难吗？' });
    await expect(hostQuestion.getByRole('button', { name: /同问/ })).toHaveCount(0);

    // Leave confirmation in game & home resume bar for guest
    await guest.getByRole('button', { name: '离开', exact: true }).click();
    await expect(guest.getByRole('dialog', { name: '确定离开会话？' })).toBeVisible();
    await expect(guest.getByRole('dialog', { name: '确定离开会话？' })).toContainText('离开后可从首页快速返回当前会话');
    await guest.getByRole('button', { name: '取消', exact: true }).click();
    await expect(guest.locator('.case-pinned')).toBeVisible();
    await guest.getByRole('button', { name: '离开', exact: true }).click();
    await guest.getByRole('button', { name: '确认离开' }).click();
    await expect(guest.locator('.home-resume-bar')).toBeVisible();
    await guest.getByRole('button', { name: '返回会话' }).click();
    await expect(guest.locator('.case-pinned')).toBeVisible();

    // Host leave confirm dialog explains host transfer
    await host.getByRole('button', { name: '离开', exact: true }).click();
    await expect(host.getByRole('dialog', { name: '确定离开会话？' })).toContainText('房主将移交其他在线成员');
    await host.getByRole('button', { name: '取消', exact: true }).click();

    // Mobile drawer keyboard focus trap & clue hypothesis triggers submit notify dot on host
    await guest.setViewportSize({ width: 390, height: 844 });
    const mobileSameButton = guest.getByRole('button', { name: /^同问/ });
    const mobileSameBox = await mobileSameButton.boundingBox();
    expect(mobileSameBox).not.toBeNull();
    expect(mobileSameBox!.width).toBeGreaterThanOrEqual(32);
    expect(mobileSameBox!.height).toBeGreaterThanOrEqual(32);
    const mobileMenuTrigger = guest.getByRole('button', { name: '打开侧栏' });
    await mobileMenuTrigger.focus();
    await guest.keyboard.press('Enter');
    await expect(guest.locator('.app-shell.mobile-menu-open')).toBeVisible();
    await expect(guest.getByRole('button', { name: '关闭侧栏' })).toBeFocused();
    await guest.keyboard.press('Shift+Tab');
    await expect(guest.getByRole('button', { name: '个人设置' })).toBeFocused();
    await guest.keyboard.press('Tab');
    await expect(guest.getByRole('button', { name: '关闭侧栏' })).toBeFocused();
    await guest.keyboard.press('Escape');
    await expect(guest.locator('.app-shell.mobile-menu-open')).toHaveCount(0);
    await expect(mobileMenuTrigger).toBeFocused();
    await guest.getByRole('button', { name: /^线索/ }).click();
    await expect(guest.locator('.clue-drawer')).toBeVisible();
    await guest.getByRole('group', { name: '线索分类' }).getByRole('button', { name: '动机' }).click();
    await expect(guest.getByRole('group', { name: '线索分类' }).getByRole('button', { name: '动机' })).toHaveAttribute('aria-pressed', 'true');
    await guest.getByRole('textbox', { name: '记录新线索' }).fill('移动端测试假设');
    await guest.getByRole('textbox', { name: '记录新线索' }).press('Enter');
    await expect(guest.locator('.clue-drawer')).toContainText('移动端测试假设');
    await expect(guest.locator('.clue-drawer .clue-item').filter({ hasText: '移动端测试假设' })).toContainText('动机');
    await expect(guest.locator('.clue-drawer .clue-item').filter({ hasText: '移动端测试假设' })).toContainText('浏览器访客');
    await guest.getByRole('button', { name: '关闭线索' }).click();
    await guest.setViewportSize({ width: 1280, height: 900 });

    // Host receives both clue dot (2nd clue) and submit notify dot (clues organized)
    await expect(host.getByTestId('clue-notify-dot')).toBeVisible();
    await expect(host.getByTestId('submit-notify-dot')).toBeVisible();
    await expect(host.getByTestId('submit-notify-dot')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(host.getByTestId('submit-notify-dot')).toHaveCSS('border-top-color', 'rgb(91, 43, 32)');
    await expect(submissionTrigger).toHaveAttribute('title', '线索已整理，可准备提交答案');

    // Private single-input submission with double confirm & multi-submit precision score
    await submissionTrigger.click();
    await expect(host.getByTestId('submit-notify-dot')).toHaveCount(0);
    const hostAnswer = '多年前海难后吃了同伴的肉，如今味道不同；男子和同伴；愧疚；人肉与味道不一样';
    await host.getByRole('textbox', { name: '你的推理答案' }).fill(hostAnswer);
    await expect(guest.locator('body')).not.toContainText(hostAnswer);
    await host.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
    await expect(host.locator('.submit-confirm')).toContainText('第 1 次提交');
    await host.locator('.submit-confirm').getByRole('button', { name: '取消', exact: true }).click();
    await expect(host.locator('.submit-confirm')).toHaveCount(0);
    await host.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
    await host.locator('.submit-confirm').getByRole('button', { name: '确认提交', exact: true }).click();
    await expect(host.locator('.submission-progress')).toContainText('已提交 · 1 次');
    const draftClearedAfterSubmit = await host.evaluate(() => (
      Object.keys(localStorage).filter((key) => key.startsWith('soup:draft:'))
    ));
    expect(draftClearedAfterSubmit).toEqual([]);
    await expect(host.getByRole('textbox', { name: '你的推理答案' })).toBeEnabled();
    await expect(host.locator('.submission-drawer').getByRole('button', { name: '重新提交', exact: true })).toBeVisible();

    // Guest submits twice to verify re-submission & precision score deduction
    await guest.getByRole('button', { name: /提交答案/ }).click();
    await guest.getByRole('textbox', { name: '你的推理答案' }).fill('初步猜测');
    await guest.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
    await guest.locator('.submit-confirm').getByRole('button', { name: '确认提交', exact: true }).click();
    await expect(guest.locator('.submission-progress')).toContainText('已提交 · 1 次');
    await guest.getByRole('textbox', { name: '你的推理答案' }).fill(hostAnswer);
    await guest.locator('.submission-drawer').getByRole('button', { name: '重新提交', exact: true }).click();
    await expect(guest.locator('.submit-confirm')).toContainText('第 2 次提交');
    await guest.locator('.submit-confirm').getByRole('button', { name: '确认提交', exact: true }).click();
    await expect(guest.locator('.submission-progress')).toContainText('已提交 · 2 次');

    const reveal = host.getByRole('button', { name: '揭晓真相' });
    await expect(reveal).toBeEnabled();
    await reveal.click();

    // Direct truth & scores reveal with black host mark, high-light awards, and score details expanded by default
    await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
    await expect(host.locator('.result-header .claude-mark path')).toHaveAttribute('fill', '#1F1E1D');
    await expect(host.locator('.result-summary')).toContainText('浏览器房主');
    await expect(host.locator('.result-summary')).toContainText('95 分');
    await expect(host.locator('.result-hint-pill').first()).toContainText('本局使用 1 次提示');
    await expect(host.locator('.result-awards-grid')).toContainText('最佳推理');
    await expect(host.locator('.result-awards-grid')).toContainText('破冰神探');
    await expect(host.locator('.truth-card')).toContainText('多年前男子与同伴流落海上');
    const details = host.locator('.result-details-stack details');
    await expect(details).toHaveCount(3);
    await expect(details.nth(0)).not.toHaveAttribute('open', '');
    await expect(details.nth(1)).toHaveAttribute('open', '');
    await expect(details.nth(2)).not.toHaveAttribute('open', '');
    await details.nth(0).locator('summary').click();
    await expect(details.nth(0)).toContainText('多年前的海难中');
    await expect(details.nth(0)).toContainText('本局关键破局时刻');
    const scoreCards = details.nth(1).locator('.score-row-card');
    await expect(scoreCards).toHaveCount(2);
    await expect(scoreCards.nth(0)).toContainText('#1');
    await expect(scoreCards.nth(0)).toContainText('浏览器房主');
    await expect(scoreCards.nth(0)).toContainText('内容 100 分 · 提交 1 次 · 精准分 95');
    await expect(scoreCards.nth(1)).toContainText('#2');
    await expect(scoreCards.nth(1)).toContainText('浏览器访客');
    await expect(scoreCards.nth(1)).toContainText('内容 100 分 · 提交 2 次 · 精准分 85');
    await expect(scoreCards.nth(1)).toContainText('85 分');
    const firstRubricText = await scoreCards.nth(0).locator('.rubric-items').innerText();
    expect(firstRubricText).toMatch(/(?:事实要点|关键因果|核心因果|核心反转)[^·\n]*·\s*权重 35/);
    expect(firstRubricText).toMatch(/(?:事实要点|关键因果|核心因果|核心反转)[^·\n]*·\s*权重 20/);
    expect(firstRubricText).toMatch(/(?:事实要点|关键因果|核心因果|核心反转)[^·\n]*·\s*权重 15/);
    expect(firstRubricText).not.toMatch(/\b[FCR]\d\b/);
    await details.nth(2).locator('summary').click();
    await expect(details.nth(2)).toContainText('1 分（本轮 +1）');

    // Read-only settings modal & keyboard focus trap in Result phase
    const settingsTrigger = host.getByRole('button', { name: '个人设置' });
    await settingsTrigger.focus();
    await host.keyboard.press('Enter');
    await expect(host.locator('.settings-modal')).toContainText('会话进行中不可修改');
    await expect(host.locator('.settings-modal')).not.toContainText('减弱动效');
    await expect(host.getByRole('button', { name: '关闭设置' })).toBeFocused();
    await host.keyboard.press('Shift+Tab');
    await expect(host.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
    await host.keyboard.press('Tab');
    await expect(host.getByRole('button', { name: '关闭设置' })).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(settingsTrigger).toBeFocused();

    // Reload recovery
    await host.reload();
    await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
    await expect(host.locator('.result-summary')).toContainText('95 分');

    // Dissolve double confirm + home URL/localStorage cleanup
    const roomCode = new URL(host.url()).searchParams.get('room')!;
    await host.getByRole('button', { name: '解散房间', exact: true }).click();
    await host.getByRole('button', { name: '取消', exact: true }).click();
    await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
    await host.getByRole('button', { name: '解散房间', exact: true }).click();
    await host.getByRole('button', { name: '确认解散并清空积分' }).click();
    await expect(host.getByRole('heading', { name: '房间已解散' })).toBeVisible();
    await expect(guest.getByRole('heading', { name: '房间已解散' })).toBeVisible();

    await host.getByRole('button', { name: '返回首页' }).click();
    await expect(host.locator('.home-greeting')).toContainText('你好，今天聊点什么？');
    await expect(host.locator('.sidebar-new-chat')).toBeVisible();
    expect(new URL(host.url()).searchParams.get('room')).toBeNull();
    const storedSession = await host.evaluate((code) => localStorage.getItem(`soup:session:${code}`), roomCode);
    expect(storedSession).toBeNull();

    // Verify creating a new room immediately after returning from dissolved works on the same socket
    await host.getByLabel('昵称').fill('二轮房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');

    expect(errors).toEqual([]);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test('口令失效后从带 ?room= 且保留 token 的页面重新输入口令不会重复入房，token 失效时回退 join', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  const errors: string[] = [];
  host.on('pageerror', (error) => errors.push(error.message));
  guest.on('pageerror', (error) => errors.push(error.message));
  try {
    await host.goto('/');
    await fillAccess(host, '重连房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');
    const roomUrl = host.url();
    const roomCode = new URL(roomUrl).searchParams.get('room')!;

    // Clear cookie while keeping ?room= and localStorage session token -> must resume, not duplicate join
    await hostContext.clearCookies();
    await host.goto(roomUrl);
    await expect(host.getByRole('tab', { name: '加入会话' })).toHaveAttribute('aria-selected', 'true');

    // Clicking sidebar "新建会话" on Home must switch back to create mode and KEEP existing host session token
    await host.locator('.sidebar-new-chat').click();
    await expect(host.getByRole('tab', { name: '新建会话' })).toHaveAttribute('aria-selected', 'true');
    expect(new URL(host.url()).searchParams.get('room')).toBeNull();
    const keptSession = await host.evaluate((code) => localStorage.getItem(`soup:session:${code}`), roomCode);
    expect(keptSession).toBeTruthy();
    await host.getByRole('tab', { name: '加入会话' }).click();
    await expect(host.getByLabel('房间邀请码')).toHaveValue('');

    // Mobile drawer opens and auto-closes when viewport expands back to desktop width, releasing focus trap
    await host.setViewportSize({ width: 390, height: 844 });
    await host.getByRole('button', { name: '打开侧栏' }).click();
    await expect(host.locator('.app-shell.mobile-menu-open')).toBeVisible();
    await host.setViewportSize({ width: 1280, height: 900 });
    await expect(host.locator('.app-shell.mobile-menu-open')).toHaveCount(0);
    await expect(host.locator('aside.app-sidebar')).not.toHaveAttribute('aria-modal', 'true');
    await host.getByLabel('昵称').click();
    await expect(host.getByLabel('昵称')).toBeFocused();

    // Return to ?room= URL and resume with kept host token
    await host.goto(roomUrl);
    await fillAccess(host, '重连房主');
    await host.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');
    await expect(host.locator('.sidebar-member-item')).toHaveCount(1);
    await expect(host.locator('.sidebar-host-tag')).toHaveCount(1);

    // Install a single switchable WebSocket interceptor for auto-resume, manual-submit, and in-room reconnect failure tests
    let wsMode: 'pass' | 'delay' | 'timeout' = 'delay';
    let latestWs: { close: () => void } | null = null;
    await host.routeWebSocket(/\/socket\.io\//, (ws) => {
      latestWs = ws;
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (wsMode === 'delay' && typeof message === 'string' && message.includes('room:resume')) {
          setTimeout(() => server.send(message), 250);
          return;
        }
        if (wsMode === 'timeout' && typeof message === 'string' && message.includes('room:resume')) {
          const ackMatch = message.match(/^42(\d+)/);
          const ackId = ackMatch?.[1] ?? '';
          // Forward to server so the server genuinely binds this socket & broadcasts room:snapshot,
          // while client receives a failure ACK (simulating client-side timeout after server resumed).
          server.send(message);
          ws.send(`43${ackId}[${JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: '模拟恢复超时' } })}]`);
          return;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        if (wsMode === 'timeout' && typeof message === 'string' && message.startsWith('43')) {
          // Drop the late server ACK so client sees only our simulated failure + server's late room:snapshot broadcast
          return;
        }
        ws.send(message);
      });
    });

    // 1) Delayed auto-resume on reload with valid cookie + valid token disables sidebar "新建会话" until resume completes
    await host.reload();
    await expect(host.locator('.sidebar-new-chat')).toBeDisabled();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');

    // 2) Manual submit in flight disables sidebar "新建会话"
    await hostContext.clearCookies();
    await host.goto(roomUrl);
    await fillAccess(host, '重连房主');
    const joinSubmit = host.getByRole('button', { name: '加入会话', exact: true }).last();
    await joinSubmit.click();
    await expect(host.locator('.sidebar-new-chat')).toBeDisabled();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');

    // 3) In-room disconnect + reconnect failure while holding existing snapshotRef (NO page reload, NO sidebar reset):
    //    must drop to Home, ignore late room:snapshot, disconnect the bound socket itself, and allow creating a different new room directly
    wsMode = 'timeout';
    latestWs?.close();
    await expect(host.locator('.toast')).toContainText('模拟恢复超时');
    await expect(host.locator('.home-greeting')).toBeVisible();
    await expect(host.locator('.sidebar-new-chat')).toBeEnabled();

    wsMode = 'pass';
    await host.getByRole('tab', { name: '新建会话' }).click();
    await host.getByLabel('昵称').fill('超时后新开房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');
    const tempRoomCode = new URL(host.url()).searchParams.get('room');
    expect(tempRoomCode).toBeTruthy();
    expect(tempRoomCode).not.toBe(roomCode);
    // Leave the temporary new room and return to original roomUrl
    await host.getByRole('button', { name: '离开会话' }).click();
    await expect(host.locator('.home-greeting')).toBeVisible();
    await host.goto(roomUrl);
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');

    // Clear cookie and plant invalid session token -> must clear stale token and fall back to room:join
    await guest.goto(roomUrl);
    await guest.evaluate((code) => {
      localStorage.setItem(`soup:session:${code}`, JSON.stringify({
        roomCode: code,
        playerId: 'stale-player',
        token: 'invalid-session-token-0123456789',
      }));
    }, roomCode);
    await guest.reload();
    expect(new URL(guest.url()).searchParams.get('room')).toBe(roomCode);
    await fillAccess(guest, '回退访客');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(guest.locator('.sidebar-members')).toContainText('成员 2/8');
    await expect(host.locator('.sidebar-members')).toContainText('成员 2/8');
    const refreshedSession = await guest.evaluate((code) => localStorage.getItem(`soup:session:${code}`), roomCode);
    expect(refreshedSession).not.toContain('invalid-session-token-0123456789');

    // Disconnected player editing answer -> same story restarted while offline -> reconnects in-place with clean answer state
    const thirdContext = await browser.newContext();
    const third = await thirdContext.newPage();
    third.on('pageerror', (error) => errors.push(error.message));
    try {
      await third.goto(roomUrl);
      await fillAccess(third, '三号队友');
      await third.getByRole('button', { name: '加入会话', exact: true }).last().click();
      await expect(host.locator('.sidebar-members')).toContainText('成员 3/8');

      const seaTopic = host.locator('.topic-card').filter({ hasText: '餐厅里的海龟汤' });
      await seaTopic.getByRole('button', { name: '开始', exact: true }).click();
      await expect(guest.locator('.case-pinned')).toContainText('男子走进一家餐厅');

      // Guest edits answer (dirty state) and then goes offline
      await guest.getByRole('button', { name: '提交答案' }).click();
      await guest.getByLabel('你的推理答案').fill('上一局未提交的旧草稿内容');
      await guestContext.setOffline(true);

      // Host and third submit, reveal, play again, and start the EXACT SAME story while guest is offline
      await host.getByRole('button', { name: '提交答案' }).click();
      await host.getByLabel('你的推理答案').fill('海难同伴人肉味道不同愧疚');
      await host.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
      await host.getByRole('button', { name: '确认提交' }).click();

      await third.getByRole('button', { name: '提交答案' }).click();
      await third.getByLabel('你的推理答案').fill('海难同伴');
      await third.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
      await third.getByRole('button', { name: '确认提交' }).click();

      const revealBtn = host.getByRole('button', { name: '揭晓真相' });
      await expect(revealBtn).toBeEnabled();
      await revealBtn.click();
      await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
      await host.getByRole('button', { name: '再来一局' }).click();
      await expect(host.locator('.sidebar-score-heading')).toHaveText('房间积分');
      await expect(host.locator('.sidebar-member-score')).toHaveCount(3);
      await expect(seaTopic.locator('.topic-played-badge')).toHaveText('已玩过');
      await host.reload();
      await expect(seaTopic.locator('.topic-played-badge')).toHaveText('已玩过');
      await expect(host.locator('.sidebar-member-score')).toHaveCount(3);
      await seaTopic.getByRole('button', { name: '开始', exact: true }).click();
      await expect(host.locator('.case-pinned')).toContainText('男子走进一家餐厅');

      // Guest reconnects in-place (no page reload) -> roundId changed, so Game remounts with empty answer box
      await guestContext.setOffline(false);
      await expect(guest.locator('.connection-banner')).toHaveCount(0);
      await guest.getByRole('button', { name: '提交答案' }).click();
      await expect(guest.getByLabel('你的推理答案')).toHaveValue('');
    } finally {
      await thirdContext.close();
    }

    expect(errors).toEqual([]);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test('掉线成员在房间解散后重连，清理失效房间参数和恢复令牌', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.goto('/');
    await fillAccess(host, '解散房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');
    const roomCode = new URL(host.url()).searchParams.get('room')!;

    await guest.goto(host.url());
    await fillAccess(guest, '断线访客');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 2/8');
    await guestContext.setOffline(true);

    await host.getByRole('button', { name: '解散房间', exact: true }).click();
    await host.getByRole('button', { name: '确认解散并清空积分' }).click();
    await guestContext.setOffline(false);

    await expect(guest.locator('.home-greeting')).toBeVisible();
    await expect.poll(() => new URL(guest.url()).searchParams.has('room')).toBe(false);
    expect(await guest.evaluate((code) => localStorage.getItem(`soup:session:${code}`), roomCode)).toBeNull();
    await guest.reload();
    await expect(guest.getByRole('tab', { name: '新建会话' })).toHaveAttribute('aria-selected', 'true');
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test('首页昵称默认留空并提示填写，同名玩家可加入后在等待房修改昵称', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.addInitScript(() => localStorage.setItem('soup:nickname', '历史默认昵称'));
    await host.goto('/');
    await expect(host.getByLabel('昵称')).toHaveValue('');
    await expect(host.locator('.sidebar-profile-name')).toHaveText('未设置');
    await expect(host.locator('#nickname-hint')).toContainText('请先填写昵称');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.getByText('请先填写昵称', { exact: true })).toBeVisible();

    await fillAccess(host, '同名玩家');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');

    await guest.goto(host.url());
    await expect(guest.getByLabel('昵称')).toHaveValue('');
    await expect(guest.locator('#nickname-hint')).toContainText('重名也可以加入');
    await fillAccess(guest, '同名玩家');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 2/8');
    await expect(host.locator('.sidebar-member-item').filter({ hasText: '同名玩家' })).toHaveCount(2);

    await guest.getByRole('button', { name: '个人设置' }).click();
    await guest.locator('.settings-modal').getByLabel('昵称').fill('改名后的玩家');
    await guest.locator('.settings-modal').getByRole('button', { name: '保存' }).click();
    await expect(guest.locator('.sidebar-profile-name')).toHaveText('改名后的玩家');
    await expect(host.locator('.sidebar-member-list')).toContainText('改名后的玩家');
    await expect(host.locator('.sidebar-member-list')).toContainText('同名玩家');

    await guest.getByRole('button', { name: '离开会话' }).click();
    await expect(guest.locator('.home-greeting')).toBeVisible();
    await expect(guest.getByLabel('昵称')).toHaveValue('');
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test('邀请链接优先写入剪贴板，兼容 HTTP，失败保留手动复制入口', async ({ page }) => {
  await page.goto('/');
  await fillAccess(page, '邀请测试');
  await page.getByRole('button', { name: '开始会话' }).click();
  const copy = page.locator('.sidebar-copy-btn');
  await expect(copy).toBeVisible();
  const link = page.url();
  expect(new URL(link).searchParams.get('room')).toBe(await page.locator('.sidebar-room-code').innerText());

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { document.body.dataset.written = text; } },
    });
  });
  await copy.click();
  await expect(page.locator('body')).toHaveAttribute('data-written', link);
  await expect(copy).toHaveText('已复制邀请链接');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = command => {
      const field = document.activeElement;
      if (command !== 'copy' || !(field instanceof HTMLTextAreaElement)) return false;
      document.body.dataset.selection = field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    };
  });
  await copy.click();
  await expect(page.locator('body')).toHaveAttribute('data-selection', link);
  await expect(copy).toHaveText('已复制邀请链接');
  await expect(page.locator('body > textarea')).toHaveCount(0);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } },
    });
    document.execCommand = () => { document.body.dataset.attempted = 'yes'; return false; };
  });
  await copy.click();
  await expect(page.locator('body')).toHaveAttribute('data-attempted', 'yes');
  await expect(copy).toHaveText('复制邀请链接');
  const manual = page.getByLabel('请手动复制邀请链接');
  await expect(manual).toHaveValue(link);
  await manual.click();
  expect(await manual.evaluate((field: HTMLTextAreaElement) =>
    field.value.slice(field.selectionStart, field.selectionEnd))).toBe(link);
  await expect(page.locator('body > textarea')).toHaveCount(0);
});

test('聊天窗口仅在贴底时自动滚动，往上翻阅时显示「检查最新消息」并可一键回底', async ({ browser }) => {
  const hostContext = await browser.newContext({ viewport: { width: 1280, height: 520 } });
  const guestContext = await browser.newContext({ viewport: { width: 1280, height: 520 } });
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.goto('/');
    await fillAccess(host, '滚动测试房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.topic-card').first()).toBeVisible();

    await guest.goto(host.url());
    await fillAccess(guest, '滚动测试访客');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 2/8');

    await topicCard(host, '餐厅里的海龟汤').getByRole('button', { name: '开始', exact: true }).click();
    await expect(host.locator('.claude-composer')).toBeVisible();
    await expect(guest.locator('.claude-composer')).toBeVisible();

    const hostScroll = host.locator('.chat-scroll');
    const jumpBtn = host.getByRole('button', { name: /检查最新消息/ });
    const guestInput = guest.getByLabel('输入消息');

    // Generate enough messages so the chat stream overflows vertically
    for (let i = 1; i <= 5; i += 1) {
      await guestInput.fill(`海龟汤里是不是有特殊食材？第 ${i} 问`);
      await guestInput.press('Enter');
      await expect(host.locator('.msg-assistant')).toHaveCount(i);
    }

    // While at bottom, new messages auto-scroll to the bottom and button stays hidden
    await expect.poll(async () => hostScroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(48);
    expect(await hostScroll.evaluate((el) => el.scrollHeight > el.clientHeight + 120)).toBe(true);
    await expect(jumpBtn).toHaveCount(0);

    // Scroll up to read earlier messages: button appears without unread badge
    await hostScroll.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(jumpBtn).toBeVisible();
    await expect(jumpBtn.locator('.jump-latest-badge')).toHaveCount(0);

    // Guest asks another question & host replies: host view must NOT auto-scroll and shows unread count
    await guestInput.fill('服务员之前认识这个男人吗？');
    await guestInput.press('Enter');
    await expect(host.locator('.msg-assistant')).toHaveCount(6);
    await host.waitForTimeout(250);

    expect(await hostScroll.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(10);
    await expect(jumpBtn).toBeVisible();
    await expect(jumpBtn.locator('.jump-latest-badge')).toBeVisible();
    const unreadNum = Number(await jumpBtn.locator('.jump-latest-badge').innerText());
    expect(unreadNum).toBeGreaterThanOrEqual(2);

    // Clicking 「检查最新消息」 scrolls back to bottom and hides the button
    await jumpBtn.click();
    await expect.poll(async () => hostScroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(48);
    await expect(jumpBtn).toHaveCount(0);

    // Back at bottom: subsequent new messages auto-scroll again
    await guestInput.fill('他以前吃过海龟汤吗？');
    await guestInput.press('Enter');
    await expect(host.locator('.msg-assistant')).toHaveCount(7);
    await expect.poll(async () => hostScroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(48);
    await expect(jumpBtn).toHaveCount(0);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});
