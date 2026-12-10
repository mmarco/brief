/** Long source text is read from an owned fixture profile, never the normal Brief profile. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { holdRequest } from './helpers/heldRequest';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { defaultSixWithQ3Files } from './helpers/gmailFixtureMail';

test('source reader wraps long imported text and keeps safe controls at compact sizes and zoom', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-reader-layout-'));
  let app: ElectronApplication | undefined;
  const longTitle = `Quarterly update ${'unbrokenSubject'.repeat(24)}`;
  const longPreview = `Preview ${'unbrokenPreview'.repeat(30)}`;
  const longFilename = `${'unbrokenAttachment'.repeat(24)}.pdf`;
  const longBody = `Body ${'unbrokenBody'.repeat(40)}`;
  const body = `<script>window.briefReaderXss = true</script>\n\nSafe text [ordinary link](https://example.invalid/document) ![tracker](https://tracker.invalid/pixel)\n\n${longBody}`;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    const page = await app.firstWindow();
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.waitForFunction(() => Boolean(window.brief));
    // Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six, report.pdf on Q3.
    await connectGmailDefaultSix(app, page, profile, defaultSixWithQ3Files());
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const summary = (await window.brief.inspectionSummaries()).find((row) => row.source === 'gmail');
            return [summary?.count, summary?.phase, summary?.pendingAttachments];
          }),
        { timeout: 30_000 },
      )
      .toEqual([6, 'complete', 0]);

    const db = new Database(join(profile, 'brief.db'));
    let recordId: string;
    try {
      const record = db
        .prepare("SELECT record_id id FROM gmail_messages WHERE title='Q3 launch sync' LIMIT 1")
        .get() as { id: string } | undefined;
      expect(record).toBeDefined();
      recordId = record!.id;
      db.prepare(
        // A text body keeps the Markdown reader, which this test checks; an HTML body shows the original view.
        "UPDATE gmail_messages SET title=?,normalized_title=?,normalized_preview=?,normalized_body=?,normalized_status=?,body_format='text' WHERE record_id=?",
      ).run(longTitle, longTitle, longPreview, body, 'ok', recordId);
      const files = db.prepare('UPDATE gmail_attachments SET filename=? WHERE record_id=?').run(longFilename, recordId);
      expect(files.changes).toBeGreaterThan(0);
    } finally {
      db.close();
    }

    const externalRequests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) externalRequests.push(request.url());
    });
    await page.context().setOffline(true);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    const row = page.locator('.record-row').filter({ hasText: longTitle });
    await expect(row).toBeVisible();
    await expect(row.locator('.search-row__excerpt')).toContainText(longPreview);
    // The current source is a scope tab (tighten-manuscript-design): Ink text and a
    // 2px Ink underline on the page, never a Rubric-filled pill; label and count stay readable.
    const assertSourceContrast = async (): Promise<void> => {
      const colors = await page.evaluate(() => {
        const tab = document.querySelector<HTMLElement>(
          '.content-browser__sources [role="tab"][aria-selected="true"]',
        )!;
        const count = tab.querySelector('.brief-scope-tab__count')!;
        const rgb = (value: string): number[] => {
          const color = value.trim();
          return color.startsWith('#')
            ? [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16))
            : color
                .match(/[\d.]+/g)!
                .slice(0, 3)
                .map(Number);
        };
        const luminance = (channels: number[]): number => {
          const [r, g, b] = channels.map((channel) => {
            const component = channel / 255;
            return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const contrast = (foreground: number[], background: number[]): number => {
          const first = luminance(foreground);
          const second = luminance(background);
          return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
        };
        let host: HTMLElement | null = tab;
        while (host && getComputedStyle(host).backgroundColor.match(/rgba\(.*,\s*0\)$|transparent/))
          host = host.parentElement;
        const background = rgb(getComputedStyle(host ?? document.body).backgroundColor);
        const tabStyle = getComputedStyle(tab);
        return {
          foreground: rgb(tabStyle.color),
          underline: rgb(tabStyle.borderBottomColor),
          ink: rgb(getComputedStyle(document.body).getPropertyValue('--brief-ink')),
          filled: tabStyle.backgroundColor,
          labelContrast: contrast(rgb(tabStyle.color), background),
          countContrast: contrast(rgb(getComputedStyle(count).color), background),
        };
      });
      expect(colors.foreground).toEqual(colors.ink);
      expect(colors.underline).toEqual(colors.ink);
      expect(colors.filled).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
      expect(colors.labelContrast).toBeGreaterThanOrEqual(4.5);
      expect(colors.countContrast).toBeGreaterThanOrEqual(4.5);
    };
    const assertListFits = async (): Promise<void> => {
      const widths = await row.evaluate((element) => {
        // Each line ends in an ellipsis inside the row; the row itself never overflows.
        const selectors = [element];
        return selectors.map((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
      });
      for (const width of widths) expect(width.scroll).toBeLessThanOrEqual(width.client + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await assertSourceContrast();
    };
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
      [1024, 720],
    ] as const) {
      await page.setViewportSize({ width, height });
      await assertListFits();
      await page.screenshot({ path: testInfo.outputPath(`content-list-${width}.png`) });
    }
    // A visible PDF filename is disabled until its verified media grant arrives.
    const media = await holdRequest(app, 'brief:contentMedia');
    await row.locator('.search-row__lead').click();
    await expect(page.getByRole('heading', { name: longTitle })).toBeVisible();
    // The mounted PDF owner also has the filename; the blue filename button is the visible action.
    const filename = page.locator('.reader-attachment').filter({ hasText: longFilename }).first();
    await expect(filename).toBeVisible();
    try {
      await expect(filename).toBeDisabled();
      await filename.focus();
      await expect(filename).not.toBeFocused();
    } finally {
      await media.release();
    }
    await expect(filename).toBeEnabled();
    await filename.focus();
    await expect(filename).toBeFocused();
    const affordance = await filename.evaluate((el) => {
      const style = getComputedStyle(el);
      return { color: style.color, border: style.borderTopColor, disabled: (el as HTMLButtonElement).disabled };
    });
    expect(affordance.disabled).toBe(false);
    // A mail file is a chip: its filename is Ink text with no border of its own (unify-inbox-reader-headers D4).
    const ink = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--brief-ink)';
      document.querySelector('.brief-theme')!.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(affordance.color).toBe(ink);
    await expect(page.getByText('Safe text', { exact: false })).toBeVisible();
    await expect(page.getByText(longBody)).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, 'briefReaderXss'))).toBeUndefined();
    expect(await page.locator('[data-testid="content-body"] img').count()).toBe(0);
    // Reveal and Save a copy are in the chip's menu (unify-inbox-reader-headers D4): the menu button stays reachable.
    const reveal = page.getByRole('button', { name: 'File actions' }).first();
    await expect(reveal).toBeVisible();
    await reveal.focus();
    await expect(reveal).toBeFocused();

    // The shared Back control sits in the top bar at every width (add-collapsible-left-navigation D6), so compact
    // windows show it without the navigation sheet.
    const backToContent = page.locator('.top-bar').getByRole('button', { name: /^Back to Content/ });
    const withBackToContent = (check: () => Promise<void>): Promise<void> => check();
    const assertFits = async (): Promise<void> => {
      const widths = await page.evaluate(() => {
        const selectors = [
          'main[data-testid="content-detail"]',
          '.content-detail__header h1',
          '.mail-attachment-chips li',
          '.content-markdown',
        ];
        return selectors.map((selector) => {
          const element = document.querySelector<HTMLElement>(selector)!;
          return { selector, client: element.clientWidth, scroll: element.scrollWidth };
        });
      });
      for (const width of widths) expect(width.scroll, width.selector).toBeLessThanOrEqual(width.client + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await withBackToContent(() => expect(backToContent).toBeVisible());
      await expect(reveal).toBeVisible();
    };
    const assertStickyBoundary = async (): Promise<void> => {
      const content = page.getByTestId('content-detail');
      expect(await content.evaluate((element) => getComputedStyle(element).paddingTop)).toBe('0px');
      await content.evaluate((element) => {
        element.scrollTop = 300;
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const top = document.querySelector('.top-bar')!.getBoundingClientRect();
            const header = document.querySelector('.page--content .content-detail__header')!.getBoundingClientRect();
            return Math.round(header.top - top.bottom);
          }),
        )
        .toBe(0);
      await content.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(page.getByText(longBody)).toBeVisible();
      await content.evaluate((element) => {
        element.scrollTop = 0;
      });
      await withBackToContent(() => expect(backToContent).toBeInViewport());
    };
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
      [1024, 720],
      [700, 720],
    ] as const) {
      await page.setViewportSize({ width, height });
      await assertFits();
      await assertStickyBoundary();
      await page.screenshot({ path: testInfo.outputPath(`reader-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(800);
    await assertFits();
    await assertStickyBoundary();
    await page.screenshot({ path: testInfo.outputPath('reader-zoom-200.png') });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'system');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            matchMedia('(prefers-color-scheme: dark)').matches &&
            matchMedia('(prefers-reduced-motion: reduce)').matches,
        ),
      )
      .toBe(true);
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await assertFits();
    await page.screenshot({ path: testInfo.outputPath('reader-dark-reduced-motion.png') });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1);
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await backToContent.click();
    await expect(row).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(800);
    await assertListFits();
    await page.screenshot({ path: testInfo.outputPath('content-list-dark-zoom-200.png') });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1);
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate((id) => {
      location.hash = `/inbox?source=gmail&record=${encodeURIComponent(id)}`;
    }, recordId);
    await expect(page.getByTestId('inbox-close-reader')).toBeVisible();
    const inboxReader = page.getByRole('region', { name: 'Content reader' });
    // The pane title owns the subject; the embedded mail message keeps its own sender and body.
    await expect(page.getByTestId('inbox-reader-bar')).toContainText('Gmail');
    await expect(inboxReader.locator('.reader-pane-title')).toHaveText(longTitle);
    await expect(inboxReader.locator('.content-detail__subject')).toHaveCount(0);
    await expect(inboxReader.locator('[data-testid="inbox-toggle-read"]')).toHaveCount(0);
    await expect(
      inboxReader.locator('.brief-inbox__reader-head').getByRole('button', { name: /Previous|Next|Latest/ }),
    ).toHaveCount(0);
    await inboxReader.evaluate((element) => {
      element.scrollTop = 300;
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const pane = document.querySelector('.brief-inbox__reader-pane')!.getBoundingClientRect();
          const toolbar = document.querySelector('.brief-inbox__reader-head')!.getBoundingClientRect();
          const history = document
            .querySelector('.brief-inbox__reader-pane .inbox-history-list')!
            .getBoundingClientRect();
          const search = document.querySelector('.top-bar')!.getBoundingClientRect();
          return {
            toolbarAtPane: Math.round(toolbar.top - pane.top),
            historyBelowToolbar: history.top >= toolbar.bottom - 1,
            paneBelowSearch: pane.top >= search.bottom - 1,
          };
        }),
      )
      .toEqual({ toolbarAtPane: 0, historyBelowToolbar: true, paneBelowSearch: true });
    expect(externalRequests).toEqual([]);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
