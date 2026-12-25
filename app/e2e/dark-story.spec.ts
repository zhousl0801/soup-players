import { expect, test, type Page } from '@playwright/test';

async function fillAccess(page: Page, nickname: string): Promise<void> {
  await page.getByLabel('昵称').fill(nickname);
  const accessInput = page.getByLabel('访问口令');
  await expect(accessInput).toBeVisible();
  await accessInput.fill('e2e-internal-code');
}

function appleCard(page: Page) {
  return page.locator('.topic-card').filter({ hasText: '外婆的苹果' });
}

test('可选投票流程与《外婆的苹果》双人对局及满分结算', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.goto('/');
    await fillAccess(host, '悬疑房主');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.topic-card').first()).toBeVisible();
    expect(await host.locator('.topic-card').count()).toBeGreaterThanOrEqual(43);

    // Ensure no topic category badge contains 汤
    const metas = await host.locator('.topic-meta').allTextContents();
    for (const meta of metas) {
      expect(meta).not.toContain('汤');
    }

    await guest.goto(host.url());
    await fillAccess(guest, '悬疑访客');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();

    await appleCard(host).getByRole('button', { name: '推荐', exact: true }).click();
    await appleCard(guest).getByRole('button', { name: '推荐', exact: true }).click();
    await host.getByRole('button', { name: '发起投票' }).click();

    // Vote stage only renders nominated candidates
    await expect(host.locator('.topic-card')).toHaveCount(1);
    await appleCard(host).getByRole('button', { name: '投票', exact: true }).click();
    await appleCard(guest).getByRole('button', { name: '投票', exact: true }).click();
    await host.getByRole('button', { name: '开始', exact: true }).click();

    await expect(host.locator('.case-pinned')).toContainText('外婆');
    await expect(guest.locator('.case-pinned')).toContainText('外婆');

    await host.getByRole('textbox', { name: '输入消息' }).fill('孩子吃的苹果有毒吗？');
    await host.getByRole('button', { name: '发送', exact: true }).click();
    await expect(host.locator('.msg-assistant-text')).toContainText('是。');
    await expect(guest.locator('.msg-assistant-text')).toContainText('是。');

    await host.getByRole('button', { name: '提示 0/3' }).click();
    await expect(host.getByRole('dialog', { name: '发起提示' })).toBeVisible();
    await host.getByRole('dialog', { name: '发起提示' }).getByRole('button', { name: '发起提示' }).click();
    await guest.getByRole('button', { name: '确认提示' }).click();
    await expect(host.locator('.msg-hint-card')).toContainText('拆开问');

    await host.getByRole('button', { name: '提交答案' }).click();
    await host.getByRole('textbox', { name: '你的推理答案' }).fill('外婆自然死亡，孩子吃了毒苹果；母亲杀死孩子；母亲在发现异常后作出极端处理；猪吃掉孩子遗体，母亲睡在猪圈');
    await host.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
    await host.locator('.submit-confirm').getByRole('button', { name: '确认提交', exact: true }).click();
    await guest.getByRole('button', { name: '提交答案' }).click();
    await guest.getByRole('textbox', { name: '你的推理答案' }).fill('暂时没有头绪');
    await guest.locator('.submission-drawer').getByRole('button', { name: '提交答案', exact: true }).click();
    await guest.locator('.submit-confirm').getByRole('button', { name: '确认提交', exact: true }).click();
    await host.getByRole('button', { name: '揭晓真相' }).click();

    await expect(host.getByRole('heading', { name: '真相揭晓' })).toBeVisible();
    await expect(host.locator('.result-hint-pill').first()).toContainText('本局使用 1 次提示');
    await expect(host.locator('.result-awards-grid')).toBeVisible();
    await expect(host.locator('.truth-card')).toContainText('外婆年迈自然死亡');
    const scoreDetails = host.locator('.result-details-stack details').nth(1);
    await expect(scoreDetails).toHaveAttribute('open', '');
    const scoreCards = scoreDetails.locator('.score-row-card');
    await expect(scoreCards.nth(0)).toContainText('#1');
    await expect(scoreCards.nth(0)).toContainText('悬疑房主');
    await expect(scoreCards.nth(0)).toContainText('内容 100 分 · 提交 1 次 · 精准分 95');
    await expect(scoreCards.nth(0)).toContainText('95 分');
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});
