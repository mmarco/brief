import { test, expect, type Page, type Locator, type TestInfo } from '@playwright/test';
import { join } from 'node:path';
import { createTestProfile, launchBriefForTest, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';
import type { ConnectorState } from '../src/shared/web/types';

async function appearance(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.evaluate((value) => {
    localStorage.setItem('brief.appearance', value);
    window.dispatchEvent(new Event('brief:appearance-change'));
  }, theme);
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
}

async function captureMatrix(page: Page, control: Locator, info: TestInfo, name: string): Promise<void> {
  const geometry = [];
  for (const width of [1440, 736, 358]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark'] as const) {
      await appearance(page, theme);
      await control.scrollIntoViewIfNeeded();
      await control.focus();
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      geometry.push({
        width,
        theme,
        control: await control.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            width: box.width,
            height: box.height,
            font: style.font,
            color: style.color,
            outline: style.outlineStyle,
            outlineWidth: style.outlineWidth,
          };
        }),
      });
      await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`) });
    }
  }
  await info.attach(`${name}-geometry`, { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' });
}

test('Settings keeps native defaults, keyboard menus and explicit fixture action boundaries', async ({}, info) => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const app = await launchSlackFixtureForTest({
    profileDir: owned.profileDir,
    fixtureEnv: {
      ...process.env,
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
      BRIEF_WHATSAPP_FIXTURE: '1',
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(owned.root, 'absent'),
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(page, 'google');
    const select = page.getByTestId('gmail-backfill-days');
    await expect(select).toHaveAccessibleName('Import');
    await expect(select).toHaveValue('365');
    await select.focus();
    // A closed native select takes Home on Windows. On macOS it changes only through the system menu, which is outside the page.
    if (process.platform === 'darwin') await select.selectOption('90');
    else {
      await select.press('Home');
      await select.press('Enter');
    }
    await expect(select).toHaveValue('90');
    expect(
      await page.evaluate(
        async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts ?? [],
      ),
    ).toHaveLength(0);
    await captureMatrix(page, select, info, 'settings-select');
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await expect(select).toHaveValue('365');

    await page.evaluate(() => window.brief.connectConnector('gmail', { backfillDays: 365 }));
    const more = page.getByTestId('more-gmail-fixture-user@gmail.com');
    await expect(more).toBeEnabled({ timeout: 60_000 });
    await expect(more).toHaveAccessibleName('More actions for Gmail, fixture-user@gmail.com');
    await expect(more).toContainText('More');
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get('brief:connectConnector')!;
      const state = globalThis as unknown as { settingsPilotConnects: unknown[][] };
      state.settingsPilotConnects = [];
      ipcMain.removeHandler('brief:connectConnector');
      ipcMain.handle('brief:connectConnector', (...args) => {
        state.settingsPilotConnects.push(args.slice(1));
        return original(...args);
      });
    });
    const states = () =>
      page.evaluate(async () =>
        (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.map((a) => [a.id, a.state]),
      );
    const before = await states();
    for (const key of ['Enter', 'Space', 'ArrowDown']) {
      await more.focus();
      await more.press(key);
      await expect(page.getByRole('menu', { name: 'More actions for Gmail, fixture-user@gmail.com' })).toBeVisible();
      await expect(page.getByRole('menuitem')).toHaveText(['Reimport']);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(more).toBeFocused();
      expect(await states()).toEqual(before);
      expect(
        await app.evaluate(
          () => (globalThis as unknown as { settingsPilotConnects: unknown[][] }).settingsPilotConnects,
        ),
      ).toEqual([]);
    }
    await more.press('Enter');
    await page.getByRole('menuitem', { name: 'Reimport', exact: true }).click();
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as unknown as { settingsPilotConnects: unknown[][] }).settingsPilotConnects.length,
        ),
      )
      .toBe(1);
    await expect(more).toBeEnabled({ timeout: 60_000 });
    await captureMatrix(page, more, info, 'settings-more');
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    for (const [name, control] of [
      ['select', select],
      ['more', more],
    ] as const) {
      await control.scrollIntoViewIfNeeded();
      await control.focus();
      await expect(control).toBeInViewport();
      await expect(control).toBeFocused();
      await page.screenshot({ path: info.outputPath(`settings-${name}-zoom-200.png`) });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await more.scrollIntoViewIfNeeded();
    const touchBox = await more.boundingBox();
    expect(touchBox).not.toBeNull();
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: touchBox!.x + touchBox!.width / 2, y: touchBox!.y + touchBox!.height / 2 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.screenshot({ path: info.outputPath('settings-coarse-reduced-motion.png') });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    if (process.platform === 'win32') {
      await expect(page.getByTestId('settings-section-apple')).toHaveCount(0);
      await page.evaluate(() => {
        location.hash = '/settings/apple';
      });
      await expect(page.getByTestId('settings-brief-general')).toBeVisible();
      await expect(page.getByTestId('imessage-backfill-days')).toHaveCount(0);
      await expect(page.getByTestId('apple-mail-backfill-days')).toHaveCount(0);
      await expect(page.getByTestId('more-imessage')).toHaveCount(0);
    }
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Settings keeps Slack workspace window persistence separate from the new-workspace default', async () => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const app = await launchSlackFixtureForTest({
    profileDir: owned.profileDir,
    fixtureEnv: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(owned.root, 'absent'),
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'slack');
    const newDefault = page.getByTestId('slack-backfill-days');
    await newDefault.selectOption('90');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    const workspace = page.getByTestId('slack-window-slack:T0FIXTURE:U0ME');
    await expect(workspace).toBeEnabled({ timeout: 60_000 });
    await expect(workspace).toHaveAccessibleName('Import');
    await expect(workspace).toHaveValue('90');
    await workspace.selectOption('730');
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await window.brief.listConnectorStatus()).find((s) => s.id === 'slack')?.accounts?.[0]?.slack?.windowDays,
        ),
      )
      .toBe(730);
    await expect(newDefault).toHaveValue('90');
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await expect(workspace).toHaveValue('730');
    await expect(newDefault).toHaveValue('365');
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Settings keeps a long fixture account label and its More menu reachable at compact widths', async ({}, info) => {
  test.setTimeout(90_000);
  const owned = createTestProfile();
  const app = await launchBriefForTest({
    profileDir: owned.profileDir,
    fixtureEnv: {
      ...process.env,
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(owned.root, 'absent'),
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    const label = 'a.very.long.fixture.account.label.for.settings.acceptance@a-long-fixture-domain.example.test';
    // Decorate only the fixture's readonly presentation. Do not change stored accounts or source state.
    await app.evaluate(({ ipcMain }, fixtureLabel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get('brief:listConnectorStatus')!;
      ipcMain.removeHandler('brief:listConnectorStatus');
      ipcMain.handle('brief:listConnectorStatus', async (...args) => {
        const rows = (await original(...args)) as ConnectorState[];
        return rows.map((source) =>
          source.id === 'gmail'
            ? { ...source, accounts: (source.accounts ?? []).map((account) => ({ ...account, label: fixtureLabel })) }
            : source,
        );
      });
    }, label);
    await openSettings(page, 'google');
    await page.reload();
    const more = page.getByTestId('more-gmail-fixture-user@gmail.com');
    await expect(more).toHaveAccessibleName(`More actions for Gmail, ${label}`);
    const heading = page.getByRole('heading', { name: label, exact: true });
    await expect(heading).toBeVisible();
    await captureMatrix(page, more, info, 'settings-long-label');
    await more.press('Space');
    const menu = page.getByRole('menu', { name: `More actions for Gmail, ${label}`, exact: true });
    await expect(menu).toBeInViewport();
    await expect(menu.getByRole('menuitem')).toHaveText(['Reimport']);
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    expect(await heading.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
