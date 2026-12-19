/** Search keeps the shell field and its presentation when results fill the page. */
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { expectTopBarLead } from './helpers/topBarGeometry';

const query = 'Q3 launch sync';

async function fieldStyle(
  page: Page,
  selector: string,
): Promise<{
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  color: string;
  placeholderColor: string;
  background: string;
  iconOffset: number;
  width: number;
}> {
  return page.locator(selector).evaluate((input) => {
    const field = input.parentElement!;
    const icon = field.querySelector('span')!;
    const text = getComputedStyle(input);
    const inputRect = input.getBoundingClientRect();
    const iconRect = icon.getBoundingClientRect();
    return {
      fontFamily: text.fontFamily,
      fontSize: text.fontSize,
      fontWeight: text.fontWeight,
      color: text.color,
      placeholderColor: getComputedStyle(input, '::placeholder').color,
      background: getComputedStyle(field).backgroundColor,
      iconOffset: Math.round(Math.abs(inputRect.top + inputRect.height / 2 - (iconRect.top + iconRect.height / 2))),
      width: Math.round(field.getBoundingClientRect().width),
    };
  });
}

test('Search keeps the shell field at regular, compact and native zoom sizes', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-search-field-style-'));
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(profile, {
      BRIEF_GMAIL_FIXTURE: '1',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, profile);
    await expect
      .poll(async () => (await page.evaluate((q) => window.brief.search(q), query)).sourceHits.length, {
        timeout: 45_000,
      })
      .toBeGreaterThan(0);

    const compare = async (nativeZoom = false): Promise<void> => {
      await page.evaluate(() => {
        location.hash = '/content';
      });
      const persistent = page.locator('.top-bar .search-bar__input');
      await expect(persistent).toBeVisible();
      await expect(persistent).toHaveAttribute('placeholder', 'Search or ask anything...');
      // Back, Forward and Search keep their order without overlap or overflow at every tested size.
      await expectTopBarLead(page, {
        compact: await page.evaluate(() => matchMedia('(max-width: 1100px)').matches),
        search: true,
      });
      const control = page.locator('.top-bar .search-bar__control');
      await expect(control).toHaveCSS('border-top-style', 'solid');
      const border = await control.evaluate((field) => parseFloat(getComputedStyle(field).borderTopWidth));
      expect(border).toBeGreaterThanOrEqual(0.5);
      expect(border).toBeLessThanOrEqual(1);
      expect(
        await control.evaluate((field) => {
          const shortcut = field.querySelector('kbd')!.getBoundingClientRect();
          const box = field.getBoundingClientRect();
          return shortcut.width > 0 && shortcut.right <= box.right && shortcut.left >= box.left;
        }),
      ).toBe(true);
      // Electron's native zoom and Playwright's pointer coordinates use different scales.
      if (nativeZoom) await persistent.focus();
      else await control.locator('.brief-icon').click({ timeout: 5000 });
      await expect(persistent).toBeFocused();
      await expect(control).toHaveCSS('outline-style', 'solid');
      expect(await control.evaluate((field) => parseFloat(getComputedStyle(field).outlineWidth))).toBeGreaterThan(1);
      const shellStyle = await fieldStyle(page, '.top-bar .search-bar__input');

      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, query);
      const full = page.locator('.top-bar .search-bar__input');
      await expect(full).toHaveValue(query);
      await expect(page.locator('.search-panel--full .search-row').first()).toBeVisible();
      await expect(page.getByTestId('search-status')).toBeAttached();
      await expect(page.getByTestId('search-page-input')).toHaveCount(0);
      await expect(page.getByTestId('toggle-ask')).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'Search' })).toHaveCount(1);
      await expectTopBarLead(page, {
        compact: await page.evaluate(() => matchMedia('(max-width: 1100px)').matches),
        search: true,
      });
      const fullStyle = await fieldStyle(page, '.top-bar .search-bar__input');
      expect(fullStyle).toEqual(shellStyle);
      expect(fullStyle.width).toBe(shellStyle.width);
      expect(fullStyle.iconOffset).toBeLessThanOrEqual(2);
      await full.focus();
      await expect(full).toBeFocused();
      await full.fill('Q3 launch');
      await expect(page.locator('.search-panel--dropdown')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Clear search' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    };

    await page.setViewportSize({ width: 1280, height: 860 });
    await compare();
    await page.setViewportSize({ width: 700, height: 860 });
    await compare();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(700);
    await compare(true);

    // Exercise the same full-page status region with controlled local-search
    // replies: fixture indexing usually finishes before the page opens.
    const fixtureResults = await page.evaluate((q) => window.brief.search(q), query);
    await app.evaluate(({ ipcMain }, results) => {
      ipcMain.removeHandler('brief:search');
      ipcMain.handle('brief:search', (_event, next) => {
        if (next === 'status-unavailable') throw new Error('controlled search failure');
        return { ...results, contentStatus: 'indexing' };
      });
    }, fixtureResults);
    await page.evaluate(() => {
      location.hash = '/search?q=status-indexing';
    });
    await expect(page.getByTestId('search-status')).toHaveText('Updating search index…');
    await expect(page.locator('.search-panel--full')).toHaveAttribute('data-content-status', 'indexing');
    await expect(page.locator('.search-panel--full .search-row[data-source="gmail"]').first()).toBeVisible();

    await page.evaluate(() => {
      location.hash = '/search?q=status-unavailable';
    });
    await expect(page.getByTestId('search-status')).toHaveText('Search is unavailable');
    await expect(page.locator('.search-panel--full .search-row[data-source="gmail"]').first()).toBeVisible();
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
