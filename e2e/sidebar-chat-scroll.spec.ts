import { test, expect, type Locator } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expectContextGeometry } from './helpers/sidebarGeometry';
import { launchServices } from './helpers/launchServices';
import { assertStoppedTestProfile, createTestProfile } from './helpers/profileOwnership';

const LONG_NAME = 'Quarterly planning with the regional partners and the extended launch team, 2027';

/** The long favorite's label truncates inside the People list, and the navigation does not scroll sideways. */
async function expectLongNameFits(sidebar: Locator): Promise<void> {
  const label = sidebar.getByTestId('people-list').locator('.chat-rail-row__label', { hasText: LONG_NAME });
  await expect(label).toBeVisible();
  const facts = await label.evaluate((element) => {
    const navigation = element.closest<HTMLElement>('[data-testid="shell-sidebar"]')!;
    const scroll = navigation.querySelector<HTMLElement>('.sidebar__scroll')!;
    const box = element.getBoundingClientRect();
    const edge = navigation.getBoundingClientRect();
    return {
      truncated: element.scrollWidth > element.clientWidth,
      overflow: getComputedStyle(element).textOverflow,
      insideRight: box.right <= edge.right + 0.5,
      sidebarScrolls: navigation.scrollWidth > navigation.clientWidth,
      listScrolls: scroll.scrollWidth > scroll.clientWidth,
    };
  });
  expect(facts).toEqual({
    truncated: true,
    overflow: 'ellipsis',
    insideRight: true,
    sidebarScrolls: false,
    listScrolls: false,
  });
}

test('Assistant pages and scrolls independently of the sidebar and keeps title actions reachable', async ({}, info) => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const environment = { BRIEF_NOTESTORE_PATH: join(profile, 'absent') };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, environment);
    await (await app.firstWindow()).waitForFunction(() => Boolean(window.brief));
    await app.close();
    app = undefined;
    const db = new Database(join(assertStoppedTestProfile(profile), 'brief.db'));
    try {
      const insert = db.prepare('INSERT INTO chats(id,title,created_at,last_active_at) VALUES(?,?,?,?)');
      const now = Date.now();
      db.transaction(() => {
        for (let index = 1; index <= 120; index++) {
          const suffix = String(index).padStart(3, '0');
          const time = now - index * 60_000;
          insert.run(`chat-${suffix}`, `Conversation ${suffix} with a longer title`, time, time);
        }
      })();
    } finally {
      db.close();
    }
    app = await launchServices(profile, environment);
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    // A favorite with an 80-character name for the 200% zoom check below. A saved search is the one favorite this
    // profile can hold without a connected chat source; it uses the same People-list row and label as a conversation.
    await page.evaluate((query) => window.brief.setChatFavorite({ kind: 'search', query }, true), LONG_NAME);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    const sidebar = page.locator('aside.sidebar');
    // Favorites and Recent sit in the People list, under the People entry (add-collapsible-left-navigation D3).
    const rail = sidebar.getByTestId('people-list');
    const home = sidebar.getByRole('link', { name: 'Priorities', exact: true });
    const picker = rail.getByRole('button', { name: 'Manage sources' });
    await expectContextGeometry(sidebar);
    await expect(picker).toBeVisible();
    const homeBox = await home.boundingBox();
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    const list = page.getByTestId('chats-column');
    const scroll = list.locator('.assistant-list__scroll');
    const first = list.getByTestId('chat-row-chat-001');
    await expect(first).toBeVisible();
    await expect(first.locator('.chats__preview')).toHaveCount(0);
    expect(await scroll.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    const remove = first.getByRole('button', { name: /Delete chat:/ });
    await remove.focus();
    await expect(remove).toHaveCSS('opacity', '1');
    const titleBox = await first.locator('.chats__title').boundingBox();
    const actionBox = await remove.boundingBox();
    expect(Math.abs(titleBox!.y + titleBox!.height / 2 - actionBox!.y - actionBox!.height / 2)).toBeLessThanOrEqual(4);
    const next = list.getByRole('button', { name: 'Next conversations' });
    await next.click();
    await expect(list.getByTestId('chat-row-chat-051')).toBeVisible();
    await next.click();
    await expect(list.getByTestId('chat-row-chat-120')).toBeAttached();
    expect(await list.locator('[data-testid^="chat-row-"]').count()).toBe(20);
    const last = list.getByTestId('chat-row-chat-120').getByRole('link');
    await last.click();
    const collapse = page.getByRole('button', { name: 'Collapse conversation' });
    await collapse.click();
    await expect(last).toBeInViewport();
    expect(await home.boundingBox()).toEqual(homeBox);
    await expect(picker).toBeVisible();
    await picker.focus();
    await picker.press('Enter');
    await expect(page.getByText('Show sources', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeFocused();
    await page.screenshot({ path: info.outputPath('assistant-paged-list.png') });

    await page.setViewportSize({ width: 900, height: 700 });
    await expect(list).toBeVisible();
    await expect(page.getByTestId('ask-question')).toBeHidden();
    await last.click();
    await expect(list).toBeHidden();
    await collapse.click();
    await expect(list).toBeVisible();
    await page.getByTestId('shell-nav-toggle').click();
    const compact = page.getByTestId('shell-sidebar');
    await expectContextGeometry(compact);
    await expect(compact.getByRole('button', { name: 'Manage sources' })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await page.getByTestId('shell-nav-toggle').click();
    await expect(compact.getByRole('link', { name: 'Assistant' })).toHaveCount(0);
    await expect(compact.getByRole('link', { name: 'New message' })).toBeVisible();
    // Value: protects=an 80-character name in the indented People list truncates at 200% zoom and the navigation has
    // no sideways scroll, in the compact sheet and in the wide sidebar; fails_when=the indent or a long label makes
    // shell-sidebar scroll horizontally or pushes the row past its edge; why_new=add-collapsible-left-navigation 3.5.
    await expectLongNameFits(compact);
    await page.screenshot({ path: info.outputPath('assistant-nav-zoom-200.png') });
    await page.getByRole('button', { name: 'Close panel' }).focus();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
    // 2400 CSS pixels at 200% leave 1200 pixels: wider than the compact limit, so the wide sidebar shows.
    await page.setViewportSize({ width: 2400, height: 900 });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200);
    await expect(page.getByTestId('shell-sidebar')).toHaveAttribute('aria-label', 'Main navigation');
    await expectLongNameFits(page.getByTestId('shell-sidebar'));
    await page.screenshot({ path: info.outputPath('people-list-wide-zoom-200.png') });
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
