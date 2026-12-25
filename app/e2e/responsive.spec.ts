import { expect, test } from '@playwright/test';

test('1440、768、390 三档视口在首页、选题与对话界面均无横向溢出', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.goto('/');
    for (const width of [1440, 768, 390]) {
      await host.setViewportSize({ width, height: 900 });
      await expect(host.locator('.home-card')).toBeVisible();
      expect(await host.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `home @ ${width}`).toBe(true);
    }

    await host.setViewportSize({ width: 390, height: 900 });
    await host.getByRole('button', { name: '打开侧栏' }).click();
    await host.getByRole('button', { name: '个人设置' }).click();
    await expect(host.locator('.swatches button')).toHaveCount(16);
    expect(await host.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'settings @ 390').toBe(true);
    expect(await host.locator('.settings-modal').evaluate((el) => el.scrollWidth <= el.clientWidth), 'settings modal @ 390').toBe(true);

    // Short screens (390×420 portrait & 844×390 landscape): settings modal stays scrollable and Save button stays reachable
    for (const [width, height] of [[390, 420], [844, 390]] as const) {
      await host.setViewportSize({ width, height });
      const saveBtn = host.locator('.settings-modal').getByRole('button', { name: '保存' });
      await saveBtn.scrollIntoViewIfNeeded();
      await expect(saveBtn).toBeVisible();
      const saveBox = await saveBtn.boundingBox();
      expect(saveBox, `save button bounding box @ ${width}x${height}`).not.toBeNull();
      expect(saveBox!.y + saveBox!.height, `save button within ${height}px viewport`).toBeLessThanOrEqual(height);
    }
    await host.locator('.settings-modal').getByRole('button', { name: '保存' }).click();
    await expect(host.locator('.settings-modal')).toHaveCount(0);

    await host.setViewportSize({ width: 1280, height: 900 });
    await host.getByLabel('昵称').fill('视口验收房主');
    await host.getByLabel('访问口令').fill('e2e-internal-code');
    await host.getByRole('button', { name: '开始会话' }).click();
    await expect(host.locator('.topic-card').first()).toBeVisible();
    expect(await host.locator('.topic-card').count()).toBeGreaterThanOrEqual(43);

    for (const width of [1440, 768, 390]) {
      await host.setViewportSize({ width, height: 900 });
      await expect(host.locator('.topic-grid')).toBeVisible();
      await expect(host.locator('.topic-filter-bar')).toBeVisible();
      if (width >= 768) {
        await expect(host.locator('.app-sidebar')).toBeVisible();
      } else {
        await expect(host.getByRole('button', { name: '打开侧栏' })).toBeVisible();
      }
      expect(await host.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `lobby @ ${width}`).toBe(true);
    }

    await host.getByLabel('搜索话题').fill('外婆');
    const clearSearchButton = host.getByRole('button', { name: '清除搜索' });
    const clearSearchBox = await clearSearchButton.boundingBox();
    expect(clearSearchBox).not.toBeNull();
    expect(clearSearchBox!.width).toBeGreaterThanOrEqual(32);
    expect(clearSearchBox!.height).toBeGreaterThanOrEqual(32);
    await clearSearchButton.click();
    await expect(host.getByLabel('搜索话题')).toHaveValue('');

    await guest.goto(host.url());
    await guest.getByLabel('昵称').fill('视口验收访客');
    await guest.getByLabel('访问口令').fill('e2e-internal-code');
    await guest.getByRole('button', { name: '加入会话', exact: true }).last().click();
    await host.setViewportSize({ width: 1280, height: 900 });
    await host.locator('.topic-card').filter({ hasText: '外婆的苹果' }).getByRole('button', { name: '开始', exact: true }).click();
    await expect(host.locator('.claude-composer')).toBeVisible();
    await expect(host.locator('.case-pinned')).toBeVisible();

    for (const width of [1440, 768, 390]) {
      await host.setViewportSize({ width, height: 900 });
      await expect(host.locator('.claude-composer')).toBeVisible();
      await expect(host.locator('.case-pinned')).toBeVisible();
      expect(await host.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `game @ ${width}`).toBe(true);
    }

    // Clue drawer with 10 clues on 390×844: bottom input stays inside viewport
    await host.setViewportSize({ width: 390, height: 844 });
    await host.getByRole('button', { name: /^线索/ }).click();
    const clueInput = host.getByRole('textbox', { name: '记录新线索' });
    for (let i = 1; i <= 10; i += 1) {
      await clueInput.fill(`移动端第 ${i} 条线索记录`);
      await clueInput.press('Enter');
      await expect(host.locator('.clue-drawer .clue-item')).toHaveCount(i);
    }
    const inputBox = await clueInput.boundingBox();
    expect(inputBox, 'clue input bounding box @ 390x844').not.toBeNull();
    expect(inputBox!.y, 'clue input top inside viewport').toBeGreaterThanOrEqual(0);
    expect(inputBox!.y + inputBox!.height, 'clue input bottom inside 844px viewport').toBeLessThanOrEqual(844);
    await host.getByRole('button', { name: '关闭线索' }).click();
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});
