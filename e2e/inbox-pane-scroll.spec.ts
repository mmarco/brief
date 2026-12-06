import { expect, test, type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';

/** Run `body` on an owned profile whose Slack fixture workspace holds the inbox-conversations scenario. */
async function withSlackInbox(body: (page: Page, profileDir: string) => Promise<void>): Promise<void> {
  const owned = createTestProfile();
  try {
    const app = await launchSlackFixtureForTest({
      profileDir: owned.profileDir,
      fixtureEnv: {
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_SCENARIO: 'inbox-conversations',
        BRIEF_NOTESTORE_PATH: join(owned.profileDir, 'absent'),
      },
    });
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 760 });
      await openSettings(page, 'slack');
      await page.getByTestId('add-slack-workspace').click();
      await page.getByTestId('slack-sign-in-start').click();
      await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
      await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('slack-picker-save').click();
      await body(page, owned.profileDir);
    } finally {
      await app.close();
    }
  } finally {
    owned.cleanup();
  }
}

test('Inbox panes scroll independently and keep their window controls in place', async () => {
  test.setTimeout(120_000);
  await withSlackInbox(async (page, profileDir) => {
    const db = new Database(join(profileDir, 'brief.db'), { readonly: true });
    let record: unknown;
    try {
      const original = db.prepare('SELECT record_id FROM slack_messages WHERE normalized_preview = ?').pluck();
      await expect.poll(() => original.get('Inbox original 1'), { timeout: 30_000 }).toEqual(expect.any(String));
      record = original.get('Inbox original 1');
    } finally {
      db.close();
    }
    if (typeof record !== 'string') throw new Error('Slack fixture original is missing');
    await page.evaluate((id) => {
      location.hash = `/inbox?source=slack&mode=standard&record=${encodeURIComponent(id)}`;
    }, record);

    const list = page.getByTestId('inbox-list');
    const history = page.locator('.inbox-chat-history > .inbox-history-list');
    const controls = [
      page.getByRole('navigation', { name: 'Shared navigation' }),
      page.getByRole('navigation', { name: 'App settings' }),
      page.getByTestId('inbox-toolbar'),
      page.locator('.inbox-pager'),
      page.locator('.reader-pane-header'),
      page.getByTestId('reader-reply-editor').locator('textarea'),
    ];
    for (const control of controls) await expect(control).toBeInViewport({ ratio: 1 });
    for (const scroller of [list, history]) {
      await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    }

    const controlPositions = () => Promise.all(controls.map((control) => control.boundingBox()));
    const pinned = await controlPositions();
    const checkScroll = async (scroller: Locator, other: Locator) => {
      const otherTop = await other.evaluate((el) => el.scrollTop);
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      const box = (await scroller.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 160);
      await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await other.evaluate((el) => el.scrollTop)).toBe(otherTop);
      expect(await controlPositions()).toEqual(pinned);
    };
    await checkScroll(list, history);
    await checkScroll(history, list);

    // A positioned descendant that reaches beyond the viewport must not give the document a scroll range.
    const overflow = await page.locator('.shell__content').evaluateHandle((content) => {
      const node = document.createElement('span');
      node.setAttribute('aria-hidden', 'true');
      Object.assign(node.style, { position: 'absolute', top: 'calc(100% + 320px)', width: '1px', height: '1px' });
      content.append(node);
      return node;
    });
    try {
      await page.evaluate(() => window.scrollTo(0, 1000));
      expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
      await history.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await page.mouse.wheel(0, 1600);
      await list.evaluate((el) => {
        el.scrollTop = 0;
      });
      const box = (await list.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -1600);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(await controlPositions()).toEqual(pinned);
    } finally {
      await overflow.evaluate((node) => node.remove());
    }
  });
});

// Value: protects=the For your information and Muted by rule headers pinned at the bottom of the Prioritized pane
// (inbox-attention "Headers stay in view"; add-inbox-priorities D11).
test('Prioritized keeps the lower section headers at the bottom of the pane', async () => {
  test.setTimeout(150_000);
  await withSlackInbox(async (page) => {
    // An Always default makes every incoming fixture conversation wait, so Needs your attention outgrows the pane.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'forward' }));
    await page.evaluate(() => {
      location.hash = '/inbox?source=slack&mode=prioritized';
    });
    const pane = page.locator('.brief-inbox__prioritized');
    await expect
      .poll(() => pane.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 30_000 })
      .toBeGreaterThan(200);
    const band = (bucket: 'caught-up' | 'muted') => page.getByTestId(`inbox-${bucket}-bucket`).getByRole('heading');
    for (const bucket of ['caught-up', 'muted'] as const)
      await expect(band(bucket)).toContainText(/\d conversations?$/);

    const attentionBand = page.getByTestId('inbox-attention-bucket').locator('.brief-inbox__bucket-head');
    await expect(attentionBand.locator('.inbox-pager__range')).toHaveText(/^1–\d+ conversations$/);

    /** Box edges relative to the top of the pane's visible box, read in one frame. */
    const layout = () =>
      pane.evaluate((el) => {
        const top = el.getBoundingClientRect().top + el.clientTop;
        const edges = (node: Element | null | undefined) => {
          if (!node) return null;
          const r = node.getBoundingClientRect();
          return { top: r.top - top, bottom: r.bottom - top };
        };
        const items = (bucket: string) => [
          ...el.querySelectorAll(`[data-testid="inbox-${bucket}-list"] > li .brief-inbox__item[data-row-id]`),
        ];
        return {
          height: el.clientHeight,
          info: edges(el.querySelector('[data-testid="inbox-caught-up-bucket"] > .brief-inbox__bucket-head'))!,
          muted: edges(el.querySelector('[data-testid="inbox-muted-bucket"] > .brief-inbox__bucket-head'))!,
          rows: items('attention').map(edges) as { top: number; bottom: number }[],
          firstInfo: edges(items('caught-up')[0]),
          lastInfo: edges(items('caught-up').at(-1)),
          firstMuted: edges(items('muted')[0]),
        };
      });
    const scrollTo = (top: number) =>
      pane.evaluate((el, value) => {
        el.scrollTop = value;
      }, top);
    const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
    /** Both headers inside the visible box, stacked, the lower one on its bottom edge. */
    const pinned = async () => {
      const at = await layout();
      expect(at.info.top).toBeGreaterThanOrEqual(0);
      near(at.info.bottom, at.muted.top);
      near(at.muted.bottom, at.height);
      return at;
    };

    await scrollTo(0);
    const start = await pinned();
    for (const bucket of ['caught-up', 'muted'] as const) await expect(band(bucket)).toBeInViewport({ ratio: 1 });
    // Waiting rows run on under the headers.
    expect(start.rows.some((row) => row.bottom > start.info.top)).toBe(true);
    await scrollTo(120);
    await pinned();
    // At the end of the scroll the last waiting row shows in full above the headers.
    await scrollTo(1e6);
    const end = await pinned();
    expect(end.rows.at(-1)!.bottom).toBeLessThanOrEqual(end.info.top + 1);

    // A row that keyboard focus reaches under the headers scrolls clear of them.
    await scrollTo(0);
    const under = start.rows.findIndex((row) => row.top >= start.info.top - 4);
    expect(under).toBeGreaterThan(0);
    const row = start.rows[under]!;
    await scrollTo(row.top - start.info.top - 2);
    await page
      .getByTestId('inbox-attention-list')
      .locator(':scope > li .brief-inbox__item[data-row-id]')
      .nth(under)
      .locator('.brief-inbox__row')
      .first()
      .focus();
    const focused = await layout();
    expect(focused.rows[under]!.top).toBeGreaterThanOrEqual(0);
    expect(focused.rows[under]!.bottom).toBeLessThanOrEqual(focused.info.top + 1);

    // Enter on each pinned header expands its section; the section's rows stay reachable and its header never covers
    // its own first row.
    await scrollTo(0);
    const caughtUpToggle = band('caught-up').getByRole('button');
    await caughtUpToggle.focus();
    await page.keyboard.press('Enter');
    await expect(caughtUpToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('inbox-caught-up-list').locator(':scope > li').first()).toBeAttached();
    // The open scrolls the section's header to the top of the pane, or as high as the scroll allows (this fixture's
    // section holds one conversation), with its first row under it, and keeps focus on the header; Muted by rule stays
    // pinned at the bottom.
    const headerPlaced = () =>
      pane.evaluate((el) => {
        const header = el
          .querySelector('[data-testid="inbox-caught-up-bucket"] > .brief-inbox__bucket-head')!
          .getBoundingClientRect();
        const atTop = Math.abs(header.top - (el.getBoundingClientRect().top + el.clientTop)) <= 1;
        return atTop || el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
      });
    await expect.poll(headerPlaced).toBe(true);
    const opened = await layout();
    expect(opened.info.top).toBeLessThan(start.info.top - 1);
    near(opened.firstInfo!.top, opened.info.bottom);
    expect(opened.firstInfo!.bottom).toBeLessThanOrEqual(opened.muted.top + 1);
    near(opened.muted.bottom, opened.height);
    await expect(caughtUpToggle).toBeFocused();
    const notCovered = async () => {
      const height = await pane.evaluate((el) => el.scrollHeight - el.clientHeight);
      for (let top = 0; top <= height + 100; top += 100) {
        await scrollTo(top);
        const at = await layout();
        expect(at.muted.bottom).toBeLessThanOrEqual(at.height + 1);
        if (at.firstInfo) expect(at.info.bottom).toBeLessThanOrEqual(at.firstInfo.top + 1);
        if (at.firstMuted) expect(at.muted.bottom).toBeLessThanOrEqual(at.firstMuted.top + 1);
      }
    };
    await notCovered();
    await scrollTo(1e6);
    const infoEnd = await layout();
    near(infoEnd.muted.bottom, infoEnd.height);
    expect(infoEnd.lastInfo!.bottom).toBeLessThanOrEqual(infoEnd.muted.top + 1);

    const mutedToggle = band('muted').getByRole('button');
    await mutedToggle.focus();
    await page.keyboard.press('Enter');
    await expect(mutedToggle).toHaveAttribute('aria-expanded', 'true');
    await notCovered();
    // The sections keep their names for assistive technology.
    for (const name of ['Needs your attention', 'For your information', 'Muted by rule'])
      await expect(page.getByRole('region', { name, exact: true })).toHaveCount(1);
  });
});
