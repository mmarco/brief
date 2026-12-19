import { openContent } from './helpers/settings';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

test('shared shell keeps existing routes accessible with local assets and compact navigation', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-design-foundation-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
      // The fresh profile's Ask vendor is OpenRouter. With no key, Ask is blocked (REV-24), on every machine.
      OPENROUTER_API_KEY: '',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    const externalRequests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) externalRequests.push(request.url());
    });
    await page.context().setOffline(true);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    const fontEvidence = await page.evaluate(async () => {
      const faces = await Promise.all([
        document.fonts.load('400 16px Newsreader'),
        document.fonts.load('italic 400 16px Newsreader'),
        document.fonts.load('900 16px Lato'),
        document.fonts.load('400 16px "IBM Plex Mono"'),
        document.fonts.load('400 16px "Material Symbols Outlined"'),
      ]);
      return faces.map((face) => face.length);
    });
    expect(fontEvidence).toEqual([1, 1, 1, 1, 1]);
    const roles = await page.locator('[data-testid="app-shell"]').evaluate((element) => {
      const css = getComputedStyle(element);
      return [
        '--brief-paper',
        '--brief-surface',
        '--brief-ink',
        '--brief-brand',
        '--brief-voice',
        '--brief-action-hover',
      ].map((name) => css.getPropertyValue(name).trim());
    });
    expect(roles).toEqual(['#f4f3ee', '#ffffff', '#1c1c1a', '#d9231a', '#2b4c7e', '#2f5fd0']);
    // The home page is Priorities, with its four quadrants (add-inbox-priorities D12 removed Today).
    await expect(page.getByTestId('priorities-page').getByRole('region')).toHaveCount(4);

    // Navigation starts as the icon rail; the checks below name the wide sidebar's links (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    const desktopSidebar = page.locator('aside.sidebar');
    await expect(desktopSidebar.getByRole('link', { name: 'Priorities', exact: true })).toBeVisible();
    await expect(desktopSidebar.getByRole('link', { name: 'Ask', exact: true })).toHaveCount(0);
    await expect(desktopSidebar.getByRole('heading', { name: 'Topics', exact: true })).toHaveCount(0);
    await expect(desktopSidebar.getByRole('link', { name: 'Debug', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const dock = page.getByRole('complementary', { name: 'Assistant', exact: true });
    await dock.getByRole('button', { name: 'History' }).click();
    await expect(dock.getByRole('textbox', { name: 'Search chats' })).toBeVisible();
    await page.getByRole('button', { name: 'Collapse Assistant', exact: true }).click();
    for (const [label, path] of [
      ['People', '/contacts'],
      ['Settings', '/settings'],
    ] as const) {
      await page.locator('aside.sidebar').getByRole('link', { name: label, exact: true }).click();
      // People writes its tab into the address.
      await expect.poll(() => page.evaluate(() => location.hash)).toMatch(new RegExp(`^#${path}(\\?|$)`));
      await expect(page.locator('main').first()).toBeVisible();
    }
    await desktopSidebar.getByRole('link', { name: 'Priorities', exact: true }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/');
    await expect(page.getByTestId('priorities-page').getByRole('region')).toHaveCount(4);

    await openContent(page);
    for (const [label, tab] of [
      ['Apple cards', 'apple-cards'],
      ['Google cards', 'google-cards'],
    ] as const) {
      await page.getByRole('tab', { name: label }).click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#/content?tab=${tab}`);
    }
    // The Manuscript tabs move by keyboard (Content's sections).
    const googleCards = page.getByRole('tab', { name: 'Google cards' });
    await googleCards.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('tab', { name: 'Apple cards' })).toHaveAttribute('aria-selected', 'true');
    await page
      .locator('.content-tabs__list')
      .first()
      .screenshot({ path: testInfo.outputPath('manuscript-tabs-light.png') });

    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');

    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByTestId('ask-page')).toBeVisible();
    // The owned Button is checked on People's New contact, the page's one Primary
    // (polish-manuscript-red-screens removed the Ask draft box it used to use).
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    const ownedButton = page.getByTestId('people-new-contact');
    await expect(ownedButton).toBeVisible();
    expect(await ownedButton.evaluate((element) => getComputedStyle(element).borderRadius)).toBe('0px');
    await ownedButton.focus();
    expect(await ownedButton.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none');
    await ownedButton.screenshot({ path: testInfo.outputPath('manuscript-button-light.png') });
    // Hover again on each poll: a window opening over this one (parallel e2e)
    // or the user's pointer clears :hover.
    await expect
      .poll(async () => {
        await ownedButton.hover();
        return ownedButton.evaluate((element) => getComputedStyle(element).backgroundColor);
      })
      .toBe('rgb(47, 95, 208)');
    await ownedButton.screenshot({ path: testInfo.outputPath('manuscript-button-hover.png') });

    for (const width of [1440, 1280, 1024]) {
      await page.setViewportSize({ width, height: width === 1024 ? 720 : 900 });
      await expect(page.locator('header.top-bar')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`shell-${width}.png`) });
    }
    const toggle = page.getByTestId('shell-nav-toggle');
    await toggle.click();
    await expect(page.getByTestId('shell-sidebar')).toBeVisible();
    const compactSidebar = page.getByTestId('shell-sidebar');
    await expect(compactSidebar.getByRole('link', { name: 'Priorities', exact: true })).toBeVisible();
    await expect(compactSidebar.getByRole('link', { name: 'Ask', exact: true })).toHaveCount(0);
    await expect(compactSidebar.getByRole('heading', { name: 'Topics', exact: true })).toHaveCount(0);
    await expect(compactSidebar.getByRole('link', { name: 'Assistant', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
    await toggle.click();
    await openContent(page);
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeHidden();
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByTestId('ask-page')).toBeVisible();

    await page.evaluate(() => {
      location.hash = '/settings/general';
    });
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.getByTestId('appearance-system').click();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(() => {
        location.hash = '/settings';
      });
      await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', colorScheme);
      const contrast = await page.locator('[data-testid="app-shell"]').evaluate((element) => {
        const css = getComputedStyle(element);
        const rgb = (name: string): number[] => {
          const sample = document.createElement('span');
          sample.style.color = css.getPropertyValue(name).trim();
          element.append(sample);
          const values =
            getComputedStyle(sample)
              .color.match(/[\d.]+/g)
              ?.slice(0, 3)
              .map(Number) ?? [];
          sample.remove();
          return values;
        };
        const light = (values: number[]): number =>
          values
            .map((value) => {
              const n = value / 255;
              return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
            })
            .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
        const ratio = (a: string, b: string): number => {
          const [lighter, darker] = [light(rgb(a)), light(rgb(b))].sort((x, y) => y - x);
          return (lighter! + 0.05) / (darker! + 0.05);
        };
        return {
          text: ratio('--brief-ink', '--brief-paper'),
          muted: ratio('--brief-muted', '--brief-paper'),
          button: ratio('--brief-control-ink', '--brief-control'),
          focus: ratio('--brief-focus', '--brief-surface'),
        };
      });
      expect(contrast.text).toBeGreaterThanOrEqual(4.5);
      expect(contrast.muted).toBeGreaterThanOrEqual(4.5);
      expect(contrast.button).toBeGreaterThanOrEqual(4.5);
      expect(contrast.focus).toBeGreaterThanOrEqual(3);
      await page.screenshot({ path: testInfo.outputPath(`settings-${colorScheme}.png`) });
    }
    await page.evaluate(() => {
      location.hash = '/ask';
    });

    // Offline decorations must not depend on a CDN, even on a fresh launch.
    await page.evaluate(() => document.fonts.ready);
    expect(externalRequests).toEqual([]);
    // A fresh profile's Ask vendor is OpenRouter with no key (v1.109.0.0, REV-24): the box says to save the key,
    // Send stays disabled and nothing is sent. Typing still works. assistant-workspace.spec.ts covers Send on
    // an empty question with a ready vendor (#282).
    const question = page.getByTestId('ask-question');
    await expect(page.getByTestId('ask-caption')).toHaveAttribute('data-blocked', 'true');
    await expect(page.getByTestId('ask-caption')).toContainText('Ask needs an OpenRouter key.');
    await expect(page.getByTestId('ask-send')).toBeDisabled();
    await question.fill('What is the plan?');
    await expect(page.getByTestId('ask-send')).toBeDisabled();
    await question.press('Enter');
    await expect(question).toHaveValue('What is the plan?');
    await expect(page.getByTestId('ask-composer-stop')).toHaveCount(0);
    expect(externalRequests).toEqual([]);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('native 200 percent zoom keeps navigation and the composer reachable', async ({}, testInfo) => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-design-zoom-'));
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
    await expect(page.getByTestId('shell-nav-toggle')).toBeVisible();
    await page.getByTestId('shell-nav-toggle').click();
    await page.locator('.chat-rail-footer').getByRole('link', { name: 'Settings', exact: true }).click();
    // Content is below the fold at this zoom. Focus brings it into view, and Enter opens it.
    const content = page.getByTestId('settings-section-content');
    await content.focus();
    // A display's work area can cap the 900-pixel content height (859 on a 891-pixel work area), so the zoomed viewport
    // is fractional (429.5) and innerHeight rounds it down. Compare with the exact visual viewport.
    await expect
      .poll(() =>
        content.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const view = window.visualViewport!;
          return box.top >= 0 && box.bottom <= view.height && box.left >= 0 && box.right <= view.width;
        }),
      )
      .toBe(true);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/content/);
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByTestId('ask-send')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('shell-200-percent.png') });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
