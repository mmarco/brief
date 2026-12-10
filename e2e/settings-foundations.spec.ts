import { test, expect, type ElectronApplication, type Page, type Locator, type TestInfo } from '@playwright/test';
import { createTestProfile, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { SLACK_ACME, signInSlackFixture, slackKeyOf } from './helpers/slackBrowserFixture';
import { launchStockElectron } from './helpers/stockElectronLaunch';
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
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(page, 'google');
    // The first import window of a new account is a group of buttons under the connect block (CSCS D6).
    const windowGroup = page.getByTestId('gmail-backfill-days');
    const option = (days: number) => page.getByTestId(`gmail-backfill-days-${days}`);
    await expect(windowGroup).toHaveAccessibleName('First import reaches back');
    await expect(option(365)).toHaveAttribute('aria-pressed', 'true');
    // The keyboard chooses a window: Enter on a focused button.
    const select = option(90);
    await select.focus();
    await select.press('Enter');
    await expect(option(90)).toHaveAttribute('aria-pressed', 'true');
    await expect(option(365)).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(
        async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts ?? [],
      ),
    ).toHaveLength(0);
    await captureMatrix(page, select, info, 'settings-select');
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await expect(option(365)).toHaveAttribute('aria-pressed', 'true');

    await connectGoogleFixture(app, page, owned.profileDir, undefined, { backfillDays: 365 });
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
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'slack');
    // The window of a new workspace is a group of buttons under the connect block (CSCS D6).
    const newDefault = (days: number) => page.getByTestId(`slack-backfill-days-${days}`);
    await newDefault(90).click();
    await expect(newDefault(90)).toHaveAttribute('aria-pressed', 'true');
    // Add opens the visible sign-in window; the user signs in to Acme and closes it. The picker opens; Save.
    await signInSlackFixture(app as ElectronApplication, owned.profileDir, SLACK_ACME, () =>
      page.getByTestId('add-slack-workspace').click(),
    );
    const key = slackKeyOf(SLACK_ACME);
    await page.getByTestId('slack-picker').getByTestId('slack-picker-save').click({ timeout: 30_000 });
    const workspace = page.getByTestId(`slack-window-${key}`);
    await expect(workspace).toHaveAccessibleName(/^Import window for /);
    const choice = (days: number) => workspace.getByTestId(`slack-window-${key}-${days}`);
    await expect(choice(90)).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 });
    await choice(730).click();
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await window.brief.listConnectorStatus()).find((s) => s.id === 'slack')?.accounts?.[0]?.slack?.windowDays,
        ),
      )
      .toBe(730);
    await expect(newDefault(90)).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await expect(choice(730)).toHaveAttribute('aria-pressed', 'true');
    await expect(newDefault(365)).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Settings keeps a long fixture account label and its More menu reachable at compact widths', async ({}, info) => {
  test.setTimeout(90_000);
  const owned = createTestProfile();
  const app = await launchStockElectron(owned.profileDir, { BRIEF_GMAIL_FIXTURE: '1' });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectGoogleFixture(app, page, owned.profileDir);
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
