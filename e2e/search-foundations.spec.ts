import { openContent } from './helpers/settings';
import { test, expect, type Page, type Locator, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/platformLaunch';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';

async function startPilot() {
  const owned = createTestProfile();
  const app = await launchStockElectron(owned.profileDir, {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'ollama' } }));
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, owned.profileDir);
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get('brief:askSend')!;
      if (!original) throw new Error('Missing owned Ask IPC handler');
      const state = globalThis as unknown as { searchPilotAsks: unknown[]; searchPilotRefuse: boolean };
      state.searchPilotAsks = [];
      state.searchPilotRefuse = false;
      ipcMain.removeHandler('brief:askSend');
      ipcMain.handle('brief:askSend', (...args) => {
        state.searchPilotAsks.push(args[1]);
        if (state.searchPilotRefuse) throw new Error('ask-key-missing-llmapi');
        return original(...args);
      });
    });
    return { owned, app, page };
  } catch (error) {
    await app.close();
    owned.cleanup();
    throw error;
  }
}

function questions(profile: string): string[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (
      db.prepare("SELECT content FROM chat_messages WHERE role='user' ORDER BY created_at,id").all() as {
        content: string;
      }[]
    ).map((row) => row.content);
  } finally {
    db.close();
  }
}

async function appearance(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.evaluate((value) => {
    localStorage.setItem('brief.appearance', value);
    window.dispatchEvent(new Event('brief:appearance-change'));
  }, theme);
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
}

async function captureMatrix(
  page: Page,
  controls: readonly { name: string; control: Locator }[],
  info: TestInfo,
): Promise<void> {
  const measurements = [];
  for (const width of [1440, 736, 358]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark'] as const) {
      await appearance(page, theme);
      for (const { name, control } of controls) {
        await page.mouse.move(0, 0);
        await control.scrollIntoViewIfNeeded();
        await control.focus();
        await expect(control).toBeFocused();
        await expect(control).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        measurements.push({
          name,
          width,
          theme,
          style: await control.evaluate((element) => {
            const box = element.getBoundingClientRect(),
              style = getComputedStyle(element);
            return {
              width: box.width,
              height: box.height,
              padding: style.padding,
              font: style.font,
              background: style.backgroundColor,
              color: style.color,
              outline: style.outlineStyle,
              outlineWidth: style.outlineWidth,
            };
          }),
        });
        await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`) });
        await control.hover();
        measurements.push({
          name,
          width,
          theme,
          hover: await control.evaluate((element) => {
            const style = getComputedStyle(element);
            return { background: style.backgroundColor, color: style.color };
          }),
        });
        if (width === 1440) await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}-hover.png`) });
      }
    }
  }
  writeFileSync(info.outputPath(`${controls[0]!.name}-geometry.json`), JSON.stringify(measurements, null, 2));
}

async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let n = 0; n < 24; n++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => document.activeElement === element)) return;
  }
  await expect(target).toBeFocused();
}

test('Search Clear retains native editing, Mail history, Favorite and action geometry', async ({}, info) => {
  test.setTimeout(180_000);
  const { owned, app, page } = await startPilot();
  try {
    await page.evaluate(async () => {
      await window.brief.setChatFavorite({ kind: 'search', query: 'Q3 launch' }, true);
      location.hash = '/search?q=Q3%20launch';
    });
    const input = page.locator('.top-bar .search-bar__input');
    const clear = page.getByRole('button', { name: 'Clear search', exact: true });
    await expect(input).toHaveValue('Q3 launch');
    await expect(page.getByTestId('search-tab-mail')).toBeVisible();
    await page.getByTestId('search-tab-mail').click();
    await expect(page).toHaveURL(/in=mail/);
    const trail = page.getByRole('navigation', { name: 'Navigation history' });
    await expect(trail.getByRole('button', { name: /^Back/ })).toBeDisabled();
    const row = page.locator('.search-panel--full a.search-row[role="option"]').first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByTestId('search-page-input')).toHaveCount(0);
    await expect(trail.getByRole('button', { name: /^Back/ })).toBeEnabled();
    await trail.getByRole('button', { name: /^Back/ }).click();
    await expect(page).toHaveURL(/in=mail/);
    await expect(input).toHaveValue('Q3 launch');
    await trail.getByRole('button', { name: /^Forward/ }).click();
    await expect(page.getByTestId('search-page-input')).toHaveCount(0);
    await trail.getByRole('button', { name: /^Back/ }).click();
    await expect(page).toHaveURL(/in=mail/);
    const long = 'A long query with punctuation and words that keeps native selection and Clear reachable';
    await input.fill(long);
    await input.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    expect(await input.evaluate((element) => [element.selectionStart, element.selectionEnd])).toEqual([0, long.length]);
    await captureMatrix(page, [{ name: 'search-clear', control: clear }], info);
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await clear.focus();
    await expect(clear).toBeInViewport();
    await page.screenshot({ path: info.outputPath('search-clear-zoom-200.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    for (const key of ['Enter', 'Space']) {
      await input.fill(long);
      await clear.focus();
      await clear.press(key);
      await expect(input).toHaveValue('');
      await expect(input).toBeFocused();
      await expect(clear).toHaveCount(0);
    }
    await input.fill(long);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await expect(input).toBeFocused();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await clear.focus();
    await page.screenshot({ path: info.outputPath('search-clear-coarse.png') });
    const box = (await clear.boundingBox())!;
    writeFileSync(
      info.outputPath('search-clear-coarse-geometry.json'),
      JSON.stringify({ width: box.width, height: box.height }),
    );
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(page).toHaveURL(/in=mail/);
    await expect
      .poll(() => page.evaluate(() => new URLSearchParams(location.hash.split('?')[1]).get('q') ?? ''))
      .toBe('');
    expect(await page.evaluate(() => window.brief.chatFavoriteState({ kind: 'search', query: 'Q3 launch' }))).toBe(
      true,
    );
    expect(questions(owned.profileDir)).toEqual([]);
    expect(await app.evaluate(() => (globalThis as unknown as { searchPilotAsks: unknown[] }).searchPilotAsks)).toEqual(
      [],
    );
    await cdp.detach();
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Search footer keeps native navigation, focus, dismissal and explicit Ask boundaries', async ({}, info) => {
  test.setTimeout(180_000);
  const { owned, app, page } = await startPilot();
  try {
    const query = 'Search pilot uncommon phrase with a long query and no fixture matches';
    const bar = page.getByRole('combobox', { name: 'Search', exact: true });
    const footer = page.getByTestId('search-footer');
    const all = footer.getByRole('button', { name: 'All results', exact: true });
    const ask = footer.getByRole('button', { name: 'Ask Brief', exact: true });
    await bar.fill(query);
    await expect(all).toBeVisible();
    await captureMatrix(
      page,
      [
        { name: 'search-all', control: all },
        { name: 'search-ask', control: ask },
      ],
      info,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    for (const [name, control] of [
      ['all', all],
      ['ask', ask],
    ] as const) {
      await control.focus();
      await expect(control).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`search-${name}-zoom-200.png`) });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await all.focus();
    await page.screenshot({ path: info.outputPath('search-footer-coarse.png') });
    const coarse = await Promise.all([all, ask].map((control) => control.boundingBox()));
    writeFileSync(
      info.outputPath('search-footer-coarse-geometry.json'),
      JSON.stringify(coarse.map((box) => ({ width: box!.width, height: box!.height }))),
    );
    const touch = coarse[0]!;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: touch.x + touch.width / 2, y: touch.y + touch.height / 2 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.top-bar .search-bar__input')).toHaveValue(query);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await openContent(page);
    await bar.fill(query);
    await expect(all).toBeVisible();
    for (const key of ['Enter', 'Space']) {
      await bar.focus();
      await tabTo(page, all);
      await all.press(key);
      await expect(page.locator('.top-bar .search-bar__input')).toHaveValue(query);
      // The shared top-bar field hosts the Contact mention picker on Search.
      await expect(page.getByRole('combobox', { name: 'Search' })).toHaveCount(1);
      await expect(page.getByTestId('search-page-input')).toHaveCount(0);
      await openContent(page);
      await bar.fill(query);
      await expect(all).toBeVisible();
    }
    await bar.press('Escape');
    await expect(footer).toHaveCount(0);
    await bar.fill(`${query} revised`);
    await expect(all).toBeVisible();
    await page.locator('.top-bar').click({ position: { x: 2, y: 2 } });
    await expect(footer).toHaveCount(0);
    await bar.fill('Q3 launch');
    await expect(page.locator('.search-panel--dropdown a.search-row[role="option"]').first()).toBeVisible();
    const before = page.url();
    await bar.press('ArrowDown');
    await bar.press('Enter');
    await expect(page).not.toHaveURL(before);
    await expect(page).not.toHaveURL(/#\/search/);
    expect(questions(owned.profileDir)).toEqual([]);
    expect(await app.evaluate(() => (globalThis as unknown as { searchPilotAsks: unknown[] }).searchPilotAsks)).toEqual(
      [],
    );
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Search Ask footer preserves an injected key refusal and stores one question per explicit keyboard action', async () => {
  test.setTimeout(180_000);
  const { owned, app, page } = await startPilot();
  try {
    const bar = page.getByRole('combobox', { name: 'Search', exact: true });
    const ask = page.getByTestId('search-footer').getByRole('button', { name: 'Ask Brief', exact: true });
    // Test the renderer refusal boundary without selecting or contacting a cloud backend.
    await app.evaluate(() => {
      (globalThis as unknown as { searchPilotRefuse: boolean }).searchPilotRefuse = true;
    });
    await bar.fill('Search pilot refused question');
    await ask.click();
    const alert = page.getByTestId('search-bar-ask-error');
    await expect(alert).toContainText('key');
    await expect(alert.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#/settings/search-and-assistant?tab=ai-provider',
    );
    await expect(bar).toHaveValue('Search pilot refused question');
    expect(questions(owned.profileDir)).toEqual([]);
    await app.evaluate(() => {
      (globalThis as unknown as { searchPilotRefuse: boolean }).searchPilotRefuse = false;
    });
    for (const key of ['Enter', 'Space']) {
      await bar.fill(`Search pilot explicit ${key}`);
      await expect(alert).toHaveCount(0);
      await page.getByTestId('search-footer').getByRole('button', { name: 'All results', exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(ask).toBeFocused();
      const host = page.url();
      await ask.press(key);
      await expect(page.getByRole('textbox', { name: 'Question for Assistant' })).toBeVisible();
      await expect(page).toHaveURL(host);
    }
    expect(questions(owned.profileDir)).toEqual(['Search pilot explicit Enter', 'Search pilot explicit Space']);
    expect(
      await app.evaluate(() => (globalThis as unknown as { searchPilotAsks: unknown[] }).searchPilotAsks.length),
    ).toBe(3);
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Search keeps native composition guards and modified Enter with matching compact footer geometry', async ({}, info) => {
  test.setTimeout(120_000);
  const { owned, app, page } = await startPilot();
  try {
    const bar = page.getByRole('combobox', { name: 'Search', exact: true });
    const before = page.url();
    await bar.focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: '日本語', selectionStart: 0, selectionEnd: 3 });
    await bar.press('Enter');
    await bar.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await expect(page).toHaveURL(before);
    expect(questions(owned.profileDir)).toEqual([]);
    expect(await app.evaluate(() => (globalThis as unknown as { searchPilotAsks: unknown[] }).searchPilotAsks)).toEqual(
      [],
    );
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await cdp.detach();

    // Match the baseline's no-result/no-scrollbar state. General words in the earlier query matched later-indexed rows.
    await page.setViewportSize({ width: 358, height: 900 });
    await appearance(page, 'dark');
    await bar.fill('zqxvSearchPilotUniqueUnmatchedLongQueryForCompactGeometry');
    const ask = page.getByTestId('search-footer').getByRole('button', { name: 'Ask Brief', exact: true });
    await expect(ask).toBeVisible();
    await expect(page.locator('.search-panel--dropdown a.search-row[role="option"]')).toHaveCount(0);
    await ask.focus();
    const box = (await ask.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(120);
    expect(box.height).toBe(36);
    await page.screenshot({ path: info.outputPath('search-ask-358-dark-no-results.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await bar.fill('Search pilot modified Enter');
    await bar.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await expect(page.getByRole('textbox', { name: 'Question for Assistant' })).toBeVisible();
    await expect(page).toHaveURL(before);
    expect(questions(owned.profileDir)).toEqual(['Search pilot modified Enter']);
    expect(
      await app.evaluate(() => (globalThis as unknown as { searchPilotAsks: unknown[] }).searchPilotAsks.length),
    ).toBe(1);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
