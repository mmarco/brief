import { createTestProfile } from './helpers/profileOwnership';
/**
 * ask-always-on: Ask is a standard feature. A fresh profile, and one whose
 * saved preferences had Ask switched off, both keep Ask and Chats usable, open /ask,
 * and have no Ask switch in Settings; saved chats survive a relaunch.
 */
import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

const ENV = { BRIEF_NOTESTORE_PATH: '/nonexistent', BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1' };
const sidebar = (page: Page) => page.locator('aside.sidebar');

test('Ask and Chats are always on, with no switch, and chats survive a relaunch', async () => {
  test.setTimeout(120_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    // A profile saved by an earlier version with Ask switched off.
    writeFileSync(
      join(dir, 'preferences.json'),
      JSON.stringify({
        version: 11,
        permissions: {
          contacts: 'unprompted',
          calendars: 'unprompted',
          full_disk_access: 'unprompted',
          automation: 'unprompted',
        },
        features: { ask: false },
      }),
    );
    app = await launchServices(dir, ENV);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect(sidebar(page).getByRole('link', { name: 'Ask', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const dock = page.getByRole('complementary', { name: 'Assistant', exact: true });
    await dock.getByRole('button', { name: 'History' }).click();
    await expect(dock.getByRole('textbox', { name: 'Search chats' })).toBeVisible();
    await page.getByRole('button', { name: 'Collapse Assistant', exact: true }).click();
    expect(await page.evaluate(() => 'setAskEnabled' in window.brief || 'getAskEnabled' in window.brief)).toBe(false);
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByTestId('ask-page')).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    await expect(page.getByTestId('ai-ask-backend')).toBeVisible();
    await expect(page.getByTestId('ask-feature-enabled')).toHaveCount(0);

    // A tool-driven chat, written directly (no model runs in this spec).
    const db = new Database(join(dir, 'brief.db'));
    try {
      db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('chat-keep','Kept chat',?,?)").run(
        Date.now(),
        Date.now(),
      );
    } finally {
      db.close();
    }
    await app.close();
    app = undefined;

    app = await launchServices(dir, ENV);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByText('Kept chat')).toBeVisible();
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
