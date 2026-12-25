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

test('双客户端完整对局、Claude 客户端界面、键盘焦点、直接结算、减弱动效与解散清理', async ({ browser }) => {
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
    await expect(host.locator('body')).not.toContainText('汤局');
    await expect(host.locator('body')).not.toContainText('一碗汤');
    await expect(host.locator('.motion-toggle')).toHaveCount(0);

    await fillAccess(host, '浏览器房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.sidebar-members')).toContainText('成员 1/8');
    await expect(host.locator('.sidebar-new-chat')).toHaveCount(0);
    await expect(host.getByRole('button', { name: '新建会话' })).toHaveCount(0);
    await expect(host.getByRole('button', { name: '离开会话' })).toBeVisible();
    await expect(host.locator('.sidebar-member-item')).toHaveCount(1);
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

    await topicCard(host, '餐厅里的海龟汤').getByRole('button', { name: '开始', exact: true }).click();
    await expect(host.locator('.msg-opening')).toContainText('男子走进一家餐厅');
    await expect(guest.locator('.msg-opening')).toContainText('男子走进一家餐厅');
    await expect(host.locator('.msg-system')).toHaveCount(0);
    await expect(host.locator('.sidebar-new-chat')).toHaveCount(0);
    await expect(host.locator('.clue-drawer')).toHaveCount(0);

    // Collapsible case header popover
    const titleToggle = host.getByRole('button', { name: '餐厅里的海龟汤' });
    await titleToggle.click();
    await expect(host.locator('.case-popover')).toContainText('男子走进一家餐厅');
    await titleToggle.click();
    await expect(host.locator('.case-popover')).toHaveCount(0);

    // Submission drawer keyboard focus trap & Escape close
    const submissionTrigger = host.getByRole('button', { name: '提交答案' });
    await submissionTrigger.focus();
    await host.keyboard.press('Enter');
    await expect(host.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
    await host.keyboard.press('Shift+Tab');
    await expect(host.getByRole('button', { name: '提交', exact: true })).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(submissionTrigger).toBeFocused();

    // Default send mode is question
    await expect(host.getByRole('button', { name: '提问', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await host.getByRole('textbox', { name: '输入消息' }).fill('多年前有海难吗？');
    await host.getByRole('button', { name: '发送', exact: true }).click();
    await expect(host.locator('.msg-assistant-text')).toContainText('是。');
    await expect(guest.locator('.msg-assistant-text')).toContainText('是。');

    // Hint confirmation banner appears only when requested
    await expect(host.locator('.hint-banner')).toHaveCount(0);
    await host.getByRole('button', { name: '提示 0/3' }).click();
    await expect(guest.locator('.hint-banner')).toBeVisible();
    await guest.getByRole('button', { name: '确认提示' }).click();
    await expect(host.locator('.msg-hint-card')).toContainText('先确认“之后”隔着多长时间。');
    await expect(host.locator('.msg-hint-card')).not.toContainText('汤面');

    // Challenge does not overwrite original answer
    await host.getByRole('button', { name: '复核', exact: true }).click();
    await expect(host.locator('.chat-stream')).toContainText('复核完成，原回答不变。');
    await host.getByRole('button', { name: '记为线索' }).click();
    const clueTrigger = host.getByRole('button', { name: /线索 1/ });
    await clueTrigger.focus();
    await host.keyboard.press('Enter');
    await expect(host.locator('.clue-drawer')).toContainText('#Q1 · 是。');
    await expect(host.getByRole('button', { name: '关闭线索' })).toBeFocused();
    await host.keyboard.press('Shift+Tab');
    await expect(host.getByRole('textbox', { name: '新假设' })).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(host.locator('.clue-drawer')).toHaveCount(0);
    await expect(clueTrigger).toBeFocused();

    // Mobile drawer keyboard focus trap & clue hypothesis
    await guest.setViewportSize({ width: 390, height: 844 });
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
    await guest.getByRole('textbox', { name: '新假设' }).fill('移动端测试假设');
    await guest.locator('.hypothesis-form').getByRole('button', { name: '添加' }).click();
    await expect(guest.locator('.clue-drawer')).toContainText('移动端测试假设');
    await guest.getByRole('button', { name: '关闭线索' }).click();
    await guest.setViewportSize({ width: 1280, height: 900 });

    // Private draft isolation & lock
    await submissionTrigger.click();
    await host.getByLabel('实际发生了什么？').fill('多年前海难后吃了同伴的肉，如今味道不同');
    await host.getByLabel('关键人物与关系是什么？').fill('男子和同伴');
    await host.getByLabel('核心动机是什么？').fill('愧疚');
    await host.getByLabel('最关键的手法、因果与反转是什么？').fill('人肉与味道不一样');
    await host.getByRole('button', { name: '暂存草稿' }).click();
    await expect(guest.locator('body')).not.toContainText('多年前海难后吃了同伴的肉，如今味道不同');
    await host.getByRole('button', { name: '提交', exact: true }).click();
    await guest.getByRole('button', { name: '提交答案' }).click();
    await guest.getByRole('button', { name: '跳过', exact: true }).click();
    const reveal = host.getByRole('button', { name: '揭晓真相' });
    await expect(reveal).toBeEnabled();
    await reveal.click();

    // Direct truth & scores reveal with 3 collapsed <details>
    await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
    await expect(host.locator('.result-summary')).toContainText('浏览器房主');
    await expect(host.locator('.result-summary')).toContainText('100 分');
    await expect(host.locator('.truth-card')).toContainText('多年前男子与同伴流落海上');
    const details = host.locator('.result-details-stack details');
    await expect(details).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) {
      await expect(details.nth(i)).not.toHaveAttribute('open', '');
    }
    await details.nth(0).locator('summary').click();
    await expect(details.nth(0)).toContainText('多年前的海难中');
    await details.nth(1).locator('summary').click();
    await expect(details.nth(1)).toContainText('100 分');
    await expect(details.nth(1).locator('.rubric-items').first()).toContainText('核心因果 · 权重 35');
    await expect(details.nth(1).locator('.rubric-items').first()).toContainText('核心反转 · 权重 20');
    await expect(details.nth(1).locator('.rubric-items').first()).toContainText('事实要点 · 权重 15');
    await expect(details.nth(1).locator('.rubric-items').first()).not.toContainText(/\b[FCR]\d\b/);
    await details.nth(2).locator('summary').click();
    await expect(details.nth(2)).toContainText('1 分（本轮 +1）');

    // Reduced motion toggle & keyboard focus trap inside sidebar settings modal
    const settingsTrigger = host.getByRole('button', { name: '个人设置' });
    await settingsTrigger.focus();
    await host.keyboard.press('Enter');
    await expect(host.getByRole('button', { name: '关闭设置' })).toBeFocused();
    await host.keyboard.press('Shift+Tab');
    await expect(host.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await host.keyboard.press('Tab');
    await expect(host.getByRole('button', { name: '关闭设置' })).toBeFocused();
    const motionBtn = host.getByRole('button', { name: '减弱动效' });
    await motionBtn.click();
    await expect(host.getByRole('button', { name: '已减弱动效' })).toHaveAttribute('aria-pressed', 'true');
    await expect(host.locator('html')).toHaveAttribute('data-reduce-motion', 'true');
    await host.keyboard.press('Escape');
    await expect(settingsTrigger).toBeFocused();

    // Reload recovery
    await host.reload();
    await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
    await expect(host.locator('.result-summary')).toContainText('100 分');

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
    await fillAccess(guest, '回退访客');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await expect(guest.locator('.sidebar-members')).toContainText('成员 2/8');
    await expect(host.locator('.sidebar-members')).toContainText('成员 2/8');
    const refreshedSession = await guest.evaluate((code) => localStorage.getItem(`soup:session:${code}`), roomCode);
    expect(refreshedSession).not.toContain('invalid-session-token-0123456789');
    expect(errors).toEqual([]);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});
