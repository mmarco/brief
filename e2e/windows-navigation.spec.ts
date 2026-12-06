import { test, expect } from '@playwright/test';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';
import { planTestLaunch } from './helpers/launchPlan';
import { startOwnedProcess } from '../src/shared/node/ownedProcess';
test.skip(process.platform !== 'win32', 'Native Windows presentation acceptance');
test('Windows Settings, search and navigation use supported sources and editing keys', async () => {
  const owned = createTestProfile(),
    app = await launchBriefForTest({ profileDir: owned.profileDir });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('[data-testid="app-shell"]')).toBeVisible();
    expect(await page.evaluate(() => window.brief.platform)).toBe('win32');
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.locator('[data-testid="settings-page"]')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Apple', exact: true })).toHaveCount(0);
    for (const name of ['Google', 'Microsoft', 'WhatsApp', 'Obsidian', 'Slack'])
      await expect(page.getByTestId('settings-section-' + name.toLowerCase())).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/settings/apple';
    });
    await expect(page).toHaveURL(/#\/settings\/general$/);
    await expect(page.getByRole('heading', { name: 'General', exact: true })).toBeVisible();
    await page.getByTestId('settings-section-google').click();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page).toHaveURL(/#\/settings\/general$/);
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page).toHaveURL(/#\/settings\/google$/);
    await page.keyboard.press('Control+k');
    const input = page.locator('.search-bar input');
    await expect(input).toBeFocused();
    await input.fill('one two three');
    await input.press('End');
    await input.press('Control+ArrowLeft');
    expect(await input.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(8);
    await input.press('Alt+ArrowLeft');
    await expect(page).toHaveURL(/#\/settings\/google$/);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
test('second launch restores a minimized native window without replacing its profile process', async () => {
  const owned = createTestProfile(),
    app = await launchBriefForTest({ profileDir: owned.profileDir });
  try {
    await app.firstWindow();
    const pid = await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].minimize();
      return process.pid;
    });
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()))
      .toBe(true);
    const plan = planTestLaunch({ profileDir: owned.profileDir, fixtureEnv: {}, platform: 'win32' });
    const secondary = startOwnedProcess({
      file: plan.file,
      args: plan.args.filter((a) => !a.startsWith('--remote-debugging-port=')),
      cwd: plan.cwd,
      env: plan.env,
      signal: AbortSignal.timeout(10000),
    });
    expect(await secondary.result).toMatchObject({ code: 0, signal: null });
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()))
      .toBe(false);
    expect(await app.evaluate(() => process.pid)).toBe(pid);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
