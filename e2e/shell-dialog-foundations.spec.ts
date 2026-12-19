import { test, expect, type Page } from '@playwright/test';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';

async function appearance(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.evaluate((value) => {
    localStorage.setItem('brief.appearance', value);
    window.dispatchEvent(new Event('brief:appearance-change'));
  }, theme);
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
}

test('shell foundations retain native activation, compact focus and geometry', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const app = await launchBriefForTest({
    profileDir: owned.profileDir,
    fixtureEnv: { BRIEF_SETUP_FIXTURE: 'skipped' },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    const history = page.getByRole('navigation', { name: 'Navigation history' });
    const back = history.getByRole('button', { name: /^Back/ });
    const forward = history.getByRole('button', { name: /^Forward/ });
    await expect(back).toBeDisabled();
    await expect(forward).toBeDisabled();
    await page.locator('aside.sidebar').getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByTestId('settings-section-google').click();
    await expect(back).toBeEnabled();
    await back.focus();
    await expect(page.getByRole('tooltip')).toContainText('Back to');
    await back.press('Enter');
    await expect(page).toHaveURL(/#\/settings(?:\/general)?$/);
    await expect(back).toBeDisabled();
    await forward.press('Space');
    await expect(page).toHaveURL(/#\/settings\/google$/);
    await expect(forward).toBeDisabled();
    const toggle = page.getByTestId('shell-nav-toggle');
    // A tooltip may be the top layer while the sheet is open. Move focus to Close panel before testing the sheet's
    // Escape, as navigation-history.spec.ts does.
    const dismissSheet = async () => {
      await page.getByRole('button', { name: 'Close panel' }).focus();
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    };

    for (const width of [1440, 736, 358]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await appearance(page, theme);
        // Value: protects=Back and Forward sit in the top bar at every width, and the sidebar and the sheet hold
        // none; fails_when=the chevrons move back to the sidebar header or the sheet; why_new=add-collapsible-left-
        // navigation 2.4.
        const compact = width < 1100;
        await expect(page.locator('.top-bar').getByTestId('navigation-history')).toHaveCount(1);
        await expect(history).toHaveCount(1);
        await expect.poll(async () => Math.round((await back.boundingBox())!.width)).toBe(32);
        expect(Math.round((await back.boundingBox())!.height)).toBe(32);
        expect(Math.round((await forward.boundingBox())!.width)).toBe(32);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`shell-${width}-${theme}.png`) });
        if (compact) {
          await toggle.focus();
          await toggle.press('Enter');
          await expect(toggle).toHaveAttribute('aria-expanded', 'true');
          await expect(page.getByTestId('shell-sidebar')).toBeVisible();
        }
        await expect(page.getByTestId('shell-sidebar').getByTestId('navigation-history')).toHaveCount(0);
        if (compact) await dismissSheet();
      }
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await expect.poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect((await back.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect((await forward.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await toggle.click();
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    await dismissSheet();
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    // At 200% zoom the 1440px window is compact. Back and Forward stay in the top bar, outside the sheet.
    await expect(toggle).toBeVisible();
    await expect(back).toBeInViewport();
    await expect(forward).toBeInViewport();
    await toggle.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('shell-zoom-200.png') });
    await dismissSheet();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    await page.evaluate(() => {
      location.hash = '/search';
    });
    // On /search the top bar keeps the query in the page's own search field, beside Back and Forward (#303).
    await expect(page.locator('.top-bar input')).toHaveCount(1);
    await expect(page.locator('.top-bar .search-bar--page').getByRole('combobox', { name: 'Search' })).toBeVisible();
    await expect(history).toBeVisible();
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('New contact fields retain values, feedback and native controls in both appearances', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const app = await launchBriefForTest({
    profileDir: owned.profileDir,
    fixtureEnv: { BRIEF_SETUP_FIXTURE: 'skipped' },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    // Navigation starts as the icon rail; the People link is in the wide sidebar (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page
      .locator('aside.sidebar')
      .getByRole('link', { name: /^People\b/ })
      .click();
    const trigger = page.getByTestId('people-new-contact');
    await trigger.focus();
    await trigger.press('Enter');
    const dialog = page.getByTestId('new-contact-dialog');
    const name = page.getByTestId('new-contact-name');
    const identity = page.getByTestId('new-contact-identity');
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleName('Name');
    await expect(name).toHaveAttribute('aria-required', 'true');
    await expect(name).not.toHaveAttribute('required', '');
    await expect(identity).toHaveAccessibleDescription(/Brief checks each one/);
    await name.fill('A long local Contact name '.repeat(4));
    await identity.fill('invalid-address');
    await identity.press('Enter');
    await expect(identity).toHaveAttribute('aria-invalid', 'true');
    await expect(identity).toHaveAccessibleDescription(/not a valid email/);
    await expect(identity).toHaveValue('invalid-address');
    await expect(name).toHaveValue('A long local Contact name '.repeat(4));
    await identity.fill('audit@example.test');
    await identity.press('Enter');
    await expect(identity).not.toHaveAttribute('aria-invalid', 'true');
    await expect(identity).toHaveAccessibleDescription(/Brief checks each one/);
    await expect(page.getByTestId('new-contact-identities')).toContainText('audit@example.test');
    const relationship = dialog.locator('input[list]');
    await relationship.fill('Colleague');
    expect(await relationship.evaluate((el) => document.getElementById(el.getAttribute('list')!)?.tagName)).toBe(
      'DATALIST',
    );
    for (const width of [1440, 736, 358]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await appearance(page, theme);
        await name.scrollIntoViewIfNeeded();
        await expect(name).toBeInViewport();
        await dialog.getByRole('button', { name: 'Create contact', exact: true }).scrollIntoViewIfNeeded();
        await expect(dialog.getByRole('button', { name: 'Create contact', exact: true })).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`new-contact-${width}-${theme}.png`) });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('new-contact-zoom-200.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // Existing controlled Dialog dismissal leaves focus on body. Do not change its owner in this pilot.
    // Characterized against HEAD and this implementation with an isolated native fixture probe.
    await trigger.focus();
    await trigger.press('Enter');
    await expect(name).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
