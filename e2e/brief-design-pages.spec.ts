/** Design integration uses owned profiles and existing dev fixtures only. */
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { refreshInbox } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { defaultSixWithQ3Files } from './helpers/gmailFixtureMail';

/**
 * The records of the Gmail account. The Google sign-in also connects Google Calendar and Drive (browser-session D13),
 * whose first imports can finish while the pages are visited; those records are not the pages' writes.
 */
const GMAIL_RECORD_COUNT =
  "SELECT count(*) n FROM source_records r JOIN source_accounts a ON a.id=r.account_id WHERE a.source='gmail'";

test('five presentations use real stored records and inert unavailable sections', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-design-pages-'));
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${dir}`],
    env: {
      ...process.env,
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six, report.pdf on Q3.
    await connectGmailDefaultSix(app, page, dir, defaultSixWithQ3Files());
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.phase),
      )
      .toBe('complete');
    // Contact projection is a separate worker job after source import completes.
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.listContacts()).length), { timeout: 30_000 })
      .toBeGreaterThan(0);
    const contact = await page.evaluate(async () => (await window.brief.listContacts())[0]!);
    const beforeChats = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const beforeRecords = (db.prepare(GMAIL_RECORD_COUNT).get() as { n: number }).n;
    db.close();
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    // People has three tabs; a visit with no decision waiting opens All contacts (restructure-people-three-tabs).
    // The fixture's senders are Unknown: they are listed under the Unknown senders scope.
    await page.evaluate(() => {
      location.hash = '/contacts?view=all&group=unknown';
    });
    await expect(page.getByRole('tab', { name: 'All contacts', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('people-list')).toBeVisible();
    const pages = [
      ['priorities', '/'],
      ['inbox', '/inbox?source=gmail&mode=standard'],
      ['people-list', '/contacts?view=all&group=unknown'],
      ['people-detail', `/contact/${encodeURIComponent(contact.id)}`],
      ['topic', '/ask'],
    ] as const;
    for (const [name, path] of pages) {
      await page.evaluate((path) => {
        location.hash = path;
      }, path);
      await expect(page.locator('main').first()).toBeVisible();
      if (name === 'people-list') await expect(page.getByTestId('people-list')).toBeVisible();
      if (name === 'people-detail')
        await expect(page.getByRole('heading', { name: contact.displayName, exact: true })).toBeVisible();
      if (name === 'inbox') await expect(page.getByTestId('inbox-row').first()).toBeVisible();
      // The home page is Priorities (add-inbox-priorities D12 removed Today): its four quadrants render after its read.
      if (name === 'priorities') await expect(page.getByTestId('priorities-page').getByRole('region')).toHaveCount(4);
      // Ask has one layout, with no Topic view or Files view switch (polish-manuscript-red-screens).
      if (name === 'topic') await expect(page.getByRole('link', { name: /Files view|Topic view/ })).toHaveCount(0);
      for (const width of [1440, 1280, 1024]) {
        await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 1280 ? 800 : 720 });
        await expect(page.locator('header.top-bar')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme });
          await page.evaluate(() => {
            localStorage.setItem('brief.appearance', 'system');
            window.dispatchEvent(new Event('brief:appearance-change'));
          });
          await page.screenshot({ path: testInfo.outputPath(`${name}-${width}-${colorScheme}.png`) });
        }
        // Unbuilt features are absent: no placeholder region and no roadmap line on any page.
        await expect(page.locator('main .brief-unavailable')).toHaveCount(0);
        await expect(page.locator('main')).not.toContainText('Not in Brief yet');
        if (width === 1440) {
          for (const selector of [
            '.brief-pane-layout__primary',
            '.brief-pane-layout__rail',
            '.brief-inbox__reader-pane',
          ]) {
            // Ask pins its composer while the answer has its own scroll container.
            const pane = page
              .locator(
                selector === '.brief-pane-layout__primary'
                  ? `${selector}:not(.brief-ask__primary), .brief-ask__thread-scroll`
                  : selector,
              )
              .first();
            // A Contact's primary column is one pane tall and clips (efdd1bf2, contact.css "Contact page"): its
            // conversation history (a Virtuoso list) is the column's own scroller, so that list is what must scroll.
            const scroller =
              name === 'people-detail' && selector === '.brief-pane-layout__primary'
                ? page.getByTestId('contact-history').locator('[data-virtuoso-scroller]')
                : pane;
            if (scroller !== pane) {
              await expect(scroller).toHaveCount(1);
              // The history ends inside the clipped column, and the column ends inside the window: nothing it
              // holds is cut off or pushed below the page.
              const fit = await page.evaluate(() => {
                const column = document.querySelector('.brief-contact__primary')!.getBoundingClientRect();
                const list = document
                  .querySelector('[data-testid="contact-history"] [data-virtuoso-scroller]')!
                  .getBoundingClientRect();
                return {
                  listInColumn: list.top >= column.top - 1 && list.bottom <= column.bottom + 1,
                  columnInWindow: column.bottom <= innerHeight + 1,
                  listHeight: Math.round(list.height),
                };
              });
              expect(fit, `${name}: Contact history fits its column`).toMatchObject({
                listInColumn: true,
                columnInWindow: true,
              });
              expect(fit.listHeight, `${name}: Contact history has room`).toBeGreaterThan(0);
            }
            if (await scroller.count())
              expect(await scroller.evaluate((el) => getComputedStyle(el).overflowY), `${name}: ${selector}`).toBe(
                'auto',
              );
          }
        }
      }
    }
    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail&mode=standard';
    });
    const row = page.getByTestId('inbox-row').filter({ hasText: 'Q3 launch sync' }).first();
    await expect(row).toBeVisible();
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Content reader' })).toContainText('report.pdf');
    await page.getByTestId('inbox-close-reader').click();
    await expect(row).toBeFocused();
    // The subnav has one Sources trigger.
    await expect(page.getByTestId('inbox-sources')).toBeVisible();
    // Inbox in the sidebar counts unread Inbox items for the source choice in every Inbox view; a read choice made in
    // Brief moves it (compact-inbox-density-and-controls D2).
    await page.setViewportSize({ width: 1440, height: 900 });
    const unreadCount = page.locator('aside.sidebar').getByTestId('sidebar-inbox-unread');
    const unreadTab = (await unreadCount.count())
      ? Number(((await unreadCount.locator('[aria-hidden="true"]').textContent()) || '0').replace(/\D/g, ''))
      : 0;
    if (unreadTab === 0) await expect(unreadCount).toHaveCount(0);
    await row.click();
    const messageActions = page
      .locator('[data-selected-email-actions]')
      .getByRole('group', { name: 'Message actions' });
    await expect(page.getByTestId('inbox-toggle-read')).toHaveCount(0);
    await messageActions.getByRole('button', { name: 'Mark unread' }).click();
    await expect(unreadCount.locator('[aria-hidden="true"]')).toHaveText(String(unreadTab + 1));
    await page.keyboard.press('u');
    if (unreadTab === 0) await expect(unreadCount).toHaveCount(0);
    else await expect(unreadCount.locator('[aria-hidden="true"]')).toHaveText(String(unreadTab));
    await page.getByTestId('inbox-close-reader').click();
    // Gmail fixture senders are observed-only, so the user must opt Unknown into this positive Prioritized view. Based
    // on priorities alone no longer makes a message wait (#330): only Always does.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'forward' }));
    await page.getByRole('tab', { name: 'Prioritized', exact: true }).click();
    // Prioritized shows the waiting list. For your information and Muted by rule follow it, collapsed (#331).
    await expect(page.getByTestId('inbox-attention-list')).toBeVisible();
    for (const bucket of ['inbox-caught-up-bucket', 'inbox-muted-bucket'])
      await expect(page.getByTestId(bucket).locator('.brief-inbox__bucket-toggle')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    const afterChats = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    expect(afterChats).toEqual(beforeChats);
    const afterDb = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      expect((afterDb.prepare(GMAIL_RECORD_COUNT).get() as { n: number }).n).toBe(beforeRecords);
      expect((afterDb.prepare('SELECT count(*) n FROM chat_messages').get() as { n: number }).n).toBe(0);
    } finally {
      afterDb.close();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
    for (const [name, path] of pages) {
      await page.evaluate((path) => {
        location.hash = path;
      }, path);
      // Screenshot capture can restore Playwright's viewport metrics, so set
      // and verify native zoom independently for each presentation.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
      await expect(page.locator('main').first()).toBeVisible();
      await expect(page.getByTestId('shell-nav-toggle')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${name}-200-percent.png`) });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Inbox pages a large isolated collection 25 at a time and keeps the page through the reader', async ({}, testInfo) => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-design-large-list-'));
  const app = await launchStockElectron(dir, {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, dir);
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.phase),
      )
      .toBe('complete');
    // Record the original Always rows under each rule before inserting the paging corpus.
    const originalWaiting = (unknown: 'usual' | 'quiet') =>
      page.evaluate(async (level) => {
        await window.brief.setContactLevelDefaults({ unknown: level });
        const result = await window.brief.listInboxConversations({
          source: 'gmail',
          mode: 'prioritized',
          bucket: 'attention',
          limit: 25,
        });
        return result.rows.map((row) => row.targetId);
      }, unknown);
    const quietWaiting = await originalWaiting('quiet');
    const usualWaiting = await originalWaiting('usual');
    const db = new Database(join(dir, 'brief.db'));
    try {
      const message = db.prepare('SELECT * FROM gmail_messages LIMIT 1').get() as Record<string, unknown>;
      const record = db.prepare('SELECT * FROM source_records WHERE id=?').get(message.record_id) as Record<
        string,
        unknown
      >;
      const insert = (table: string, row: Record<string, unknown>) =>
        db
          .prepare(
            `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
              .map((k) => '@' + k)
              .join(',')})`,
          )
          .run(row);
      db.transaction(() => {
        for (let i = 0; i < 250; i++) {
          const id = `design-list-${i}`;
          insert('source_records', { ...record, id, native_key: id });
          insert('gmail_messages', {
            ...message,
            record_id: id,
            message_id: id,
            thread_id: id,
            title: `Design list record ${i}`,
            normalized_title: `Design list record ${i}`,
            // Keep the last row inside Standard's 30-day default while far below the other fixture rows.
            timestamp: i === 249 ? Date.now() - 28 * 24 * 60 * 60 * 1000 : Date.now() - i,
          });
          db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)').run(id, 'INBOX');
        }
      })();
    } finally {
      db.close();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail&mode=standard';
    });
    const label = page.getByTestId('page-label');
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    // An Inbox page holds 25 conversations (INBOX_PAGE_SIZE, speed-inbox-and-unread).
    await expect(label).toHaveText('Page 1 of 11 · 1–25 of 255 conversations');
    const renderedAtStart = await page.getByTestId('inbox-row').count();
    expect(renderedAtStart).toBe(25);
    const start = Date.now();
    for (let n = 2; n <= 11; n++) {
      await page.getByTestId('page-next').click();
      await expect(label).toContainText(`Page ${n} of 11`);
    }
    const elapsed = Date.now() - start;
    await expect(label).toHaveText('Page 11 of 11 · 251–255 of 255 conversations');
    const last = page.getByTestId('inbox-row').filter({ hasText: 'Design list record 249' });
    await expect(last).toBeVisible();
    const renderedAtEnd = await page.getByTestId('inbox-row').count();
    expect(renderedAtEnd).toBe(5);
    await last.click();
    await expect(page.getByRole('region', { name: 'Content reader' })).toContainText('Design list record 249');
    await page.getByTestId('inbox-close-reader').click();
    await expect(last).toBeFocused();
    await expect(label).toHaveText('Page 11 of 11 · 251–255 of 255 conversations');
    // An Always sender's incoming record waits, so the collection pages in Needs your attention.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'forward' }));
    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail&mode=prioritized';
    });
    // The list also holds the priority bands as items (#331); count the conversation rows only.
    const waitingRows = page.getByTestId('inbox-attention-list').locator(':scope > li > .brief-inbox__item');
    await expect(waitingRows).toHaveCount(25);
    // Each priority group pages on its own (#331): the collection is the Always group, with its own pager.
    const alwaysPager = page.getByTestId('inbox-attention-list').getByRole('navigation', { name: 'Always pages' });
    await alwaysPager.getByTestId('page-next').click();
    await expect(alwaysPager.getByTestId('page-label')).toContainText('Page 2');
    // Refresh the held page after changing the policy. Only the original Always conversations can still wait.
    for (const [level, original] of [
      ['usual', usualWaiting],
      ['quiet', quietWaiting],
    ] as const) {
      await page.evaluate((unknown) => window.brief.setContactLevelDefaults({ unknown }), level);
      await refreshInbox(page);
      await expect(waitingRows).toHaveCount(original.length);
      await expect(waitingRows.filter({ hasText: /Design list record/ })).toHaveCount(0);
      // For your information and Muted by rule stay collapsed below the waiting list (#331).
      for (const bucket of ['inbox-caught-up-bucket', 'inbox-muted-bucket'])
        await expect(page.getByTestId(bucket).locator('.brief-inbox__bucket-toggle')).toHaveAttribute(
          'aria-expanded',
          'false',
        );
    }
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    await testInfo.attach('list-measurements', {
      body: JSON.stringify(
        { storedRows: 256, conversationCount: 255, renderedAtStart, renderedAtEnd, pageToFinalPageMs: elapsed },
        null,
        2,
      ),
      contentType: 'application/json',
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
