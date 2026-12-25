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
    await host.keyboard.press('Escape');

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
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});
