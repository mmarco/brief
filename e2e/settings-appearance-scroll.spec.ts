import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Settings scrolls to its last control and Light is the saved default', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-settings-appearance-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_NOTESTORE_PATH: join(profile, 'absent-notes'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 800, height: 500 });
    // Search settings run longer than the window: the Settings page scrolls inside itself.
    await page.evaluate(() => {
      location.hash = '/settings/search';
    });
    const settings = page.locator('.settings-page__detail');
    await expect(settings).toBeVisible();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    const before = await settings.evaluate((element) => ({
      height: element.clientHeight,
      content: element.scrollHeight,
    }));
    expect(before.content).toBeGreaterThan(before.height);
    await settings.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(settings.getByRole('link', { name: 'Open the debug page' })).toBeInViewport();
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);

    // The theme is a Segmented control on General.
    await page.evaluate(() => {
      location.hash = '/settings/general';
    });
    const option = (value: string) => page.getByTestId(`appearance-${value}`);
    await expect(option('light')).toHaveAttribute('aria-pressed', 'true');
    await option('dark').click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief));
    await expect(option('dark')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');

    await option('system').click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    await option('light').click();
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
