import { expect, test, type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile } from './helpers/platformLaunch';
import {
  chooseSlackConversations,
  launchSlackFixture,
  SLACK_ACME,
  slackAccountId,
} from './helpers/slackBrowserFixture';
import {
  addSlackCorpus,
  connectSlackFixtureWith,
  INBOX_CONVERSATIONS_IDS,
  inboxConversationsCorpus,
  slackFirstImportDone,
} from './helpers/slackFixtureConversations';

/**
 * Run `body` on an owned profile signed in to the fixture Slack web client (add-browser-session-sources task 17.5),
 * whose workspace Acme holds the removed Slack helper `inbox-conversations` scenario. Stock Electron on every platform.
 */
async function withSlackInbox(body: (page: Page, profileDir: string) => Promise<void>): Promise<void> {
  const owned = createTestProfile();
  try {
    const { app, page } = await launchSlackFixture(owned.profileDir);
    try {
      await page.setViewportSize({ width: 1440, height: 760 });
      await connectSlackFixtureWith(app, page, owned.profileDir, () =>
        addSlackCorpus(app, SLACK_ACME.team, inboxConversationsCorpus(Date.now())),
      );
      await chooseSlackConversations(page, slackAccountId(owned.profileDir, SLACK_ACME), INBOX_CONVERSATIONS_IDS);
      await slackFirstImportDone(owned.profileDir);
      await body(page, owned.profileDir);
    } finally {
      await app.close();
    }
  } finally {
    owned.cleanup();
  }
}

test('Inbox panes scroll independently and keep their window controls in place', async () => {
  test.setTimeout(420_000);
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
      page.getByTestId('reader-reply-editor').getByRole('textbox'),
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

// Value: protects=the waiting list, its heading and keyboard targets remain reachable in the Prioritized pane;
// fails_when=the pane loses its own scroll range, the last row is clipped, or keyboard focus cannot reveal a row.
test('Prioritized keeps waiting rows reachable while its pane scrolls', async () => {
  test.setTimeout(420_000);
  await withSlackInbox(async (page) => {
    const candidates = () =>
      page.evaluate(() =>
        window.brief.listInboxConversations({ source: 'slack', mode: 'prioritized', bucket: 'caught-up', limit: 25 }),
      );
    await expect.poll(async () => (await candidates()).rows.length, { timeout: 30_000 }).toBeGreaterThan(12);
    const targets = (await candidates()).rows.map((row) => row.conversation);
    await page.evaluate(async (conversations) => {
      for (const conversation of conversations)
        await window.brief.setConversationAttention({ conversation, level: 'always' });
    }, targets);
    await page.evaluate(() => {
      location.hash = '/inbox?source=slack&mode=prioritized';
    });
    const pane = page.locator('.brief-inbox__prioritized');
    const heading = page.getByTestId('inbox-attention-bucket').getByRole('heading', { level: 2 });
    const rows = page.getByTestId('inbox-attention-list').locator(':scope > li .brief-inbox__item[data-row-id]');
    await expect(heading).toBeVisible();
    const always = page.getByRole('heading', { name: 'Always', level: 3 });
    await expect(always).toBeVisible({ timeout: 30_000 });
    for (const scheme of ['dark', 'light'] as const) {
      await page.evaluate((value) => {
        localStorage.setItem('brief.appearance', value);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, scheme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      for (const selector of ['.brief-inbox__bucket-toggle', '.brief-inbox__group-title']) {
        const label = page.locator(selector).first();
        const colors = () =>
          label.evaluate((el) => [
            getComputedStyle(el).color,
            getComputedStyle(el).backgroundColor,
            getComputedStyle(el.closest('.brief-inbox__group-head,.brief-inbox__bucket-head')!).backgroundColor,
          ]);
        await page.mouse.move(0, 0);
        const resting = await colors();
        await label.hover();
        expect(await colors()).toEqual(resting);
      }
    }
    const sections = page.locator('.brief-inbox__bucket-head');
    await expect(sections).toHaveCount(3);
    expect(
      new Set(await sections.evaluateAll((nodes) => nodes.map((el) => getComputedStyle(el).backgroundColor))).size,
    ).toBe(1);
    for (const bucket of ['caught-up', 'muted']) {
      const button = page.getByTestId(`inbox-${bucket}-bucket`).getByRole('button').first();
      await expect(button).toBeInViewport();
      await button.focus();
      await button.press('Space');
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await button.press('Space');
      await expect(button).toHaveAttribute('aria-expanded', 'false');
    }
    // Import runs after the Slack picker closes. Wait for its waiting conversations to fill the pane.
    await expect
      .poll(() => pane.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 30_000 })
      .toBeGreaterThan(200);
    await pane.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(heading).toBeInViewport();
    await pane.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const last = rows.last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    const first = rows.first().locator('.brief-inbox__row').first();
    await first.focus();
    await expect(first).toBeInViewport();
    await expect(page.getByRole('region', { name: 'Needs your attention', exact: true })).toHaveCount(1);
  });
});
