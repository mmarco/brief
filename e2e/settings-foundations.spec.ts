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

test('File indexing starts automatically and separates local search from provider controls', async () => {
  const owned = createTestProfile();
  const app = await launchSlackFixtureForTest({
    profileDir: owned.profileDir,
    fixtureEnv: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_ASK_KEYS_FIXTURE: '1',
      LLMAPI_API_KEY: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      OPENROUTER_API_KEY: '',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'search-and-assistant');
    const region = page.getByRole('region', { name: 'Image and PDF search' });
    await expect(region.getByRole('button', { name: 'Pause indexing' })).toBeVisible();
    const edit = region.getByRole('button', { name: 'Edit limit' });
    await page.screenshot({ path: test.info().outputPath('search-summary.png') });
    await edit.click();
    const count = region.getByRole('spinbutton', { name: 'Monthly requests' });
    await expect(count).toHaveValue('1000');
    await count.fill('125');
    await expect(page.getByText(/Nomic Embed Vision/).first()).toBeVisible();
    await expect(region.getByLabel('Vision model')).toHaveCount(0);
    await expect(region.getByLabel('Slack', { exact: true })).toHaveCount(0);
    const source = region.getByRole('checkbox', { name: 'Include files added directly to Brief', exact: true });
    await expect(source).toHaveCount(0);
    await region.getByRole('button', { name: 'Save limit' }).click();
    await expect(region.getByText(/125 requests left/)).toBeVisible();
    await expect(region.getByRole('button', { name: 'Pause indexing' })).toBeVisible();
    await page.reload();
    await edit.click();
    await expect(count).toHaveValue('125');
    await region.getByRole('button', { name: 'Cancel' }).click();
    await expect(source).toHaveCount(0);
    await region.getByRole('button', { name: 'Pause indexing' }).click();
    await expect(region.getByText(/Indexing paused/)).toBeVisible();
    await region.getByRole('button', { name: 'Resume indexing' }).click();
    await expect(region.getByRole('button', { name: 'Pause indexing' })).toBeVisible();
    // Start a trail entry after the reload for Back protection.
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click({ timeout: 3500 });
    await openSettings(page, 'search-and-assistant');
    await page.getByRole('tab', { name: 'AI provider' }).click();
    const active = page.getByTestId('active-ai-provider');
    await expect(active).toContainText('OpenRouter');
    const activate = page.getByTestId('ai-activate-vendor');
    await expect(activate).toBeDisabled();
    await page.getByTestId('ai-ask-backend-openai').click();
    await expect(active).toContainText('OpenRouter');
    await expect(activate).toBeEnabled();
    expect(await page.evaluate(async () => (await window.brief.getLlmSettings()).ask.backend)).toBe('openrouter');
    await page.screenshot({ path: test.info().outputPath('vendor-preview.png') });
    await activate.click();
    await expect(active).toContainText('OpenAI');
    await expect(page.getByTestId('settings-section-search-and-assistant')).toContainText('Active AI · OpenAI');
    await page.getByRole('region', { name: 'Images and PDFs' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('vision.png') });
    await expect(page.getByRole('combobox', { name: 'Vision model', exact: true })).toHaveValue('gpt-4o-mini');
    await page.getByTestId('ai-ask-backend-anthropic').click();
    await expect(active).toContainText('OpenAI');
    await activate.click();
    await expect(active).toContainText('Claude');
    await expect(page.getByRole('combobox', { name: 'Vision model', exact: true })).toHaveValue('claude-haiku-4-5');
    const vision = page.getByRole('region', { name: 'Images and PDFs' });
    await vision.getByRole('combobox').selectOption('');
    await vision.getByLabel('Custom model ID').fill('fixture-vision');
    await vision.getByRole('checkbox').uncheck();
    const save = page.getByTestId('ai-provider-save');
    await expect(save).toBeEnabled();
    await page.getByTestId('ai-ask-backend-openai').click();
    await page.getByText('Keep editing', { exact: true }).click();
    await expect(vision.getByRole('checkbox')).not.toBeChecked();
    await page.getByRole('tab', { name: 'Search', exact: true }).click();
    await page.getByText('Keep editing', { exact: true }).click();
    await expect(page.getByTestId('active-ai-provider')).toContainText('Claude');
    const prompt = page.getByTestId('ai-ask-prompt');
    await prompt.fill('Use short paragraphs.');
    await prompt.press('Control+s');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
    for (const width of [1360, 736, 358]) {
      await page.setViewportSize({ width, height: 720 });
      await page.locator('.provider-form').evaluate((form) => {
        form.closest('.settings-page__detail')!.scrollTop = 10000;
      });
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(activate).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId('ai-ask-backend-llmapi')).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath('toolbar-' + width + '.png') });
    }
    await page.setViewportSize({ width: 1360, height: 840 });
    await page.locator('body').evaluate((el) => {
      el.style.zoom = '125%';
    });
    await expect(activate).toBeInViewport();
    await page.locator('body').evaluate((el) => {
      el.style.zoom = '';
    });
    await prompt.fill('Discard this draft');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.isVisible())
        ?.close(),
    );
    await page.getByText('Keep editing', { exact: true }).click();
    await expect(prompt).toHaveValue('Discard this draft');
    await page.getByTestId('navigation-history').getByRole('button', { name: /^Back/ }).click({ timeout: 3500 });
    await page.getByText('Keep editing', { exact: true }).click({ timeout: 3500 });
    await expect(prompt).toHaveValue('Discard this draft');
    await page.getByTestId('settings-section-general').click();
    await page.getByText('Keep editing', { exact: true }).click();
    await page.getByTestId('ai-ask-backend-openai').click();
    await page.getByText('Discard changes', { exact: true }).click();
    await expect(activate).toBeEnabled();
    const input = page.getByTestId('ai-ask-key-input');
    await input.fill('discard-fixture-key');
    await expect(activate).toBeDisabled();
    await page.getByTestId('ai-ask-backend-llmapi').click();
    await page.getByText('Discard changes', { exact: true }).click();
    await expect(input).toHaveValue('');
    await expect(save).toBeDisabled();
    await input.fill('inactive-fixture-key');
    await save.click();
    await expect(page.getByTestId('ai-ask-key-status')).toHaveText('Key saved', { timeout: 15000 });
    await expect(activate).toBeEnabled();
    await expect(active).toContainText('Claude');
    await page.reload();
    await expect(prompt).toHaveValue('Use short paragraphs.');
    await expect(vision.getByRole('checkbox')).toBeVisible();
    await expect(vision.getByRole('checkbox')).not.toBeChecked();
    await page.getByRole('tab', { name: 'Search', exact: true }).click();
    await edit.click();
    await expect(count).toHaveValue('125');
    await region.getByRole('button', { name: 'Cancel' }).click();
    await expect(source).toHaveCount(0);
  } finally {
    // A failed assertion may leave the isolated fixture on the unsaved-settings prompt.
    const page = await app.firstWindow().catch(() => null);
    if (page && !page.isClosed()) {
      const discard = page.getByRole('button', { name: 'Discard changes', exact: true });
      if (await discard.isVisible()) await discard.click();
      if (
        await page
          .getByTestId('ai-provider-save')
          .isEnabled({ timeout: 300 })
          .catch(() => false)
      ) {
        await page
          .getByRole('tab', { name: 'Search', exact: true })
          .click({ timeout: 1500 })
          .catch(() => {});
        await discard.click({ timeout: 1500 }).catch(() => {});
      }
    }
    await app.close();
    owned.cleanup();
  }
});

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
    const more = page.getByTestId('google-account-fixture-user@gmail.com-menu');
    await expect(more).toBeEnabled({ timeout: 60_000 });
    await expect(more).toHaveAccessibleName('Account actions for fixture-user@gmail.com');
    await expect(more).toHaveAttribute('title', 'Account actions for fixture-user@gmail.com');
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
      const menu = page.getByRole('menu', { name: 'Account actions for fixture-user@gmail.com' });
      await expect(menu).toBeVisible();
      await expect(menu.getByTestId('reimport-gmail-fixture-user@gmail.com')).toHaveText('Reimport Gmail');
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
    await page.getByTestId('reimport-gmail-fixture-user@gmail.com').click();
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
      await expect(
        page
          .getByTestId('settings-list')
          .locator('[data-testid^="settings-section-"]')
          .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid'))),
      ).resolves.toEqual([
        'settings-section-general',
        'settings-section-search-and-assistant',
        'settings-section-automatic-downloads',
        'settings-section-people',
        'settings-section-attention-rules',
        'settings-section-google',
        'settings-section-microsoft',
        'settings-section-whatsapp',
        'settings-section-slack',
        'settings-section-obsidian',
        'settings-section-content',
      ]);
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
    const more = page.getByTestId('google-account-fixture-user@gmail.com-menu');
    await expect(more).toHaveAccessibleName(`Account actions for ${label}`);
    const heading = page.getByRole('heading', { name: label, exact: true });
    await expect(heading).toBeVisible();
    await captureMatrix(page, more, info, 'settings-long-label');
    await more.press('Space');
    const menu = page.getByRole('menu', { name: `Account actions for ${label}`, exact: true });
    await expect(menu).toBeInViewport();
    await expect(menu.getByTestId('reimport-gmail-fixture-user@gmail.com')).toHaveText('Reimport Gmail');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    expect(await heading.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
