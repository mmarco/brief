/**
 * Required new-source surface: Gmail Content without a search dependency, on the browser path with fixture pages
 * (add-browser-session-sources task 17.1). The fixture's default mailbox holds 4 messages; "Quarterly report" has an
 * HTML body and the file report.pdf.
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { assertAttachmentNames } from './helpers/attachmentNames';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { openContent, openSettings } from './helpers/settings';

const EMAIL = 'fixture-user@gmail.com';

for (const fallback of [false, true])
  test(`Gmail Content and attachments survive restart (${fallback ? 'in-process' : 'utility process'})`, async () => {
    test.setTimeout(180_000);
    const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-content-'));
    let app: ElectronApplication | undefined;
    const launch = () =>
      electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: {
          ...process.env,
          BRIEF_GMAIL_FIXTURE: '1',
          BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0',
        },
        timeout: 30000,
      });
    try {
      app = await launch();
      let page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await connectGoogleFixture(app, page, dir);
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const s = (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail');
              return { count: s?.count, pending: s?.pendingAttachments, phase: s?.phase };
            }),
          { timeout: 60000 },
        )
        .toEqual({ count: 4, pending: 0, phase: 'complete' });
      await assertAttachmentNames(app, page, dir, 'gmail');
      await expect(page.evaluate(() => window.brief.attachmentAction('/etc/passwd', 'reveal'))).rejects.toThrow(
        'Invalid argument for attachmentAction',
      );
      await expect(page.evaluate(() => window.brief.attachmentAction('0'.repeat(64), 'reveal'))).rejects.toThrow(
        'Attachment was removed',
      );
      // 1 Google sign-in connects the 4 Google sources (D13): Google Calendar is connected for the same account.
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.listConnectorStatus()))
              .find((s) => s.id === 'google-calendar')
              ?.accounts?.map((a) => a.key),
          { timeout: 60000 },
        )
        .toEqual([EMAIL]);
      if (!fallback) {
        await openSettings(page, 'google');
        await expect(page.getByTestId(`google-account-${EMAIL}`)).toContainText('Gmail');
        await expect(page.getByTestId(`google-account-${EMAIL}-menu`)).toBeVisible();
      }
      await openContent(page);
      await expect(page.getByText('4 stored items')).toBeVisible();
      await page
        .getByRole('link')
        .filter({ hasText: 'Quarterly report' })
        .filter({ hasNotText: 'Re: Quarterly report' })
        .first()
        .click();
      await expect(page.getByRole('heading', { name: 'Quarterly report', exact: true })).toBeVisible();
      await expect(page.getByTestId('import-issues')).toHaveCount(0);
      await expect(page.getByText('report.pdf', { exact: true }).first()).toBeVisible();
      // Each ready file is a chip whose menu holds Reveal and Save a copy (unify-inbox-reader-headers D4).
      await expect(page.getByRole('button', { name: 'File actions' }).first()).toBeVisible();
      // An HTML body shows in its original view (native-email-rendering): the emphasis is in the email's frame.
      await expect(page.frameLocator('iframe.email-original__frame').locator('b')).toHaveText('attached');
      await page.getByRole('button', { name: /^Back to Content/ }).click();
      await expect(page.getByText('4 stored items')).toBeVisible();
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await assertAttachmentNames(app!, page, dir, 'gmail');
      await openContent(page);
      await expect(page.getByText('4 stored items')).toBeVisible();
      // Deleting is an explicit choice now; Disconnect alone keeps the data (tested in migrated-source-disconnect.spec.ts).
      const state = await page.evaluate(async () => {
        const accountId = (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')!.accountId!;
        return window.brief.disconnectConnector('gmail', { retention: 'delete', accountId });
      });
      expect(state.status).toBe('not-connected');
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(page.getByText('0 stored items')).toBeVisible();
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('Content shows 50 items a page with Previous and Next, and Back returns to the same page and item', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-content-pages-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectGoogleFixture(app, page, dir);
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.phase,
          ),
        { timeout: 60_000 },
      )
      .toBe('complete');
    const db = new Database(join(dir, 'brief.db'));
    const record = db.prepare("SELECT * FROM source_records WHERE state='live' LIMIT 1").get() as Record<
      string,
      unknown
    >;
    const message = db.prepare('SELECT * FROM gmail_messages WHERE record_id=?').get(record.id) as Record<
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
      for (let i = 0; i < 125; i++) {
        const id = 'browse-fixture-' + i;
        insert('source_records', { ...record, id, native_key: id });
        insert('gmail_messages', {
          ...message,
          record_id: id,
          message_id: id,
          title: 'Fixture item ' + i,
          normalized_title: 'Fixture item ' + i,
          timestamp: i === 124 ? 1 : Date.now() - i,
        });
      }
    })();
    db.close();
    await openContent(page);
    await expect(page.getByText('129 stored items')).toBeVisible();
    const rows = page.locator('[data-testid="content-list"] > li');
    const label = page.getByTestId('page-label');
    await expect(label).toHaveText('Page 1 of 3 · 1–50 of 129 items');
    await expect(rows).toHaveCount(50);
    // Reaching the end of a page loads nothing more.
    await rows.last().scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 5000);
    await page.waitForTimeout(500);
    await expect(rows).toHaveCount(50);
    await expect(page.getByTestId('page-previous')).toBeDisabled();
    await page.getByTestId('page-next').click();
    await expect(label).toHaveText('Page 2 of 3 · 51–100 of 129 items');
    await expect(rows).toHaveCount(50);
    await page.getByTestId('page-next').click();
    await expect(label).toHaveText('Page 3 of 3 · 101–129 of 129 items');
    await expect(rows).toHaveCount(29);
    await expect(page.getByTestId('page-next')).toBeDisabled();
    const item = page.getByRole('link').filter({ hasText: 'Fixture item 124' });
    await expect(item).toBeVisible();
    await item.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Fixture item 124', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Back to Content/ }).click();
    await expect(label).toHaveText('Page 3 of 3 · 101–129 of 129 items');
    await expect(page.getByRole('link').filter({ hasText: 'Fixture item 124' })).toBeFocused();
    await page.getByTestId('page-previous').click();
    await expect(label).toHaveText('Page 2 of 3 · 51–100 of 129 items');
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
