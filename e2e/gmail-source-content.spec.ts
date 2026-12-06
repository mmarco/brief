import { assertAttachmentNames } from './helpers/attachmentNames';
/** Required new-source surface: Gmail Content without a search dependency. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openContent, openSettings } from './helpers/settings';
const revealLabel = process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder';
for (const fallback of [false, true])
  test(`Gmail Content and attachments survive restart (${fallback ? 'in-process' : 'utility process'})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-content-'));
    let app: ElectronApplication | undefined;
    const launch = () =>
      electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: {
          ...process.env,
          BRIEF_GMAIL_FIXTURE: '1',
          BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
          BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0',
        },
        timeout: 30000,
      });
    try {
      app = await launch();
      let page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await page.evaluate(() => window.brief.connectConnector('gmail'));
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const s = (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail');
              return { count: s?.count, pending: s?.pendingAttachments, phase: s?.phase };
            }),
          { timeout: 30000 },
        )
        .toEqual({ count: 6, pending: 0, phase: 'complete' });
      await assertAttachmentNames(app, page, dir, 'gmail');
      await expect(page.evaluate(() => window.brief.attachmentAction('/etc/passwd', 'reveal'))).rejects.toThrow(
        'Invalid argument for attachmentAction',
      );
      await expect(page.evaluate(() => window.brief.attachmentAction('0'.repeat(64), 'reveal'))).rejects.toThrow(
        'Attachment was removed',
      );
      // The Gmail fixture's sign-in grants Gmail only: Google Calendar offers to add Calendar access, Gmail is unaffected.
      const calendar = await page.evaluate(async () =>
        (await window.brief.listConnectorStatus()).find((s) => s.id === 'google-calendar'),
      );
      expect(calendar).toMatchObject({
        status: 'not-connected',
        accounts: [{ key: 'fixture-user@gmail.com', state: 'scope-missing' }],
      });
      expect(
        await page.evaluate(
          async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'google-calendar')?.phase,
        ),
      ).toBe('access-not-granted');
      if (!fallback) {
        await openSettings(page, 'google');
        await expect(page.getByTestId('grant-google-fixture-user@gmail.com')).toHaveText('Grant access to all');
        await expect(page.getByTestId('account-google-calendar-fixture-user@gmail.com')).toContainText(
          'Access not granted',
        );
        await expect(page.getByTestId('disconnect-google-fixture-user@gmail.com')).toBeVisible();
      }
      await openContent(page);
      await expect(page.getByText('6 stored items')).toBeVisible();
      if (!fallback) await page.screenshot({ path: '/tmp/brief-content-browser.png' });
      await page.getByRole('link').filter({ hasText: 'Q3 launch sync' }).first().click();
      await expect(page.getByRole('heading', { name: 'Q3 launch sync', exact: true })).toBeVisible();
      await expect(page.getByText('report.pdf', { exact: true })).toHaveCount(2);
      // Each ready file is a chip whose menu holds Reveal and Save a copy (unify-inbox-reader-headers D4).
      await expect(page.getByRole('button', { name: 'File actions' })).toHaveCount(2);
      // An HTML body shows in its original view (native-email-rendering): the list is in the email's frame.
      await expect(page.frameLocator('iframe.email-original__frame').locator('li')).toHaveCount(2);
      if (!fallback) await page.screenshot({ path: '/tmp/brief-content-detail.png' });
      await page.getByRole('button', { name: /^Back to Content/ }).click();
      await expect(page.getByText('6 stored items')).toBeVisible();
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await assertAttachmentNames(app!, page, dir, 'gmail');
      await openContent(page);
      await expect(page.getByText('6 stored items')).toBeVisible();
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
  const dir = mkdtempSync(join(tmpdir(), 'brief-content-pages-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.phase),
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
    await expect(page.getByText('131 stored items')).toBeVisible();
    const rows = page.locator('[data-testid="content-list"] > li');
    const label = page.getByTestId('page-label');
    await expect(label).toHaveText('Page 1 of 3 · 1–50 of 131 items');
    await expect(rows).toHaveCount(50);
    // Reaching the end of a page loads nothing more.
    await rows.last().scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 5000);
    await page.waitForTimeout(500);
    await expect(rows).toHaveCount(50);
    await expect(page.getByTestId('page-previous')).toBeDisabled();
    await page.getByTestId('page-next').click();
    await expect(label).toHaveText('Page 2 of 3 · 51–100 of 131 items');
    await expect(rows).toHaveCount(50);
    await page.getByTestId('page-next').click();
    await expect(label).toHaveText('Page 3 of 3 · 101–131 of 131 items');
    await expect(rows).toHaveCount(31);
    await expect(page.getByTestId('page-next')).toBeDisabled();
    const item = page.getByRole('link').filter({ hasText: 'Fixture item 124' });
    await expect(item).toBeVisible();
    await item.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Fixture item 124', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Back to Content/ }).click();
    await expect(label).toHaveText('Page 3 of 3 · 101–131 of 131 items');
    await expect(page.getByRole('link').filter({ hasText: 'Fixture item 124' })).toBeFocused();
    await page.getByTestId('page-previous').click();
    await expect(label).toHaveText('Page 2 of 3 · 51–100 of 131 items');
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an older profile's single Google credential is adopted for its account without a new sign-in (add-multiple-google-accounts)", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-upgrade-'));
  let app: ElectronApplication | undefined;
  const launch = (mode: string) =>
    electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: mode, BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
      timeout: 30000,
    });
  const state = join(dir, 'connector-state'),
    accounts = join(state, 'google-accounts');
  try {
    app = await launch('1');
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count,
          ),
        { timeout: 30000 },
      )
      .toBe(6);
    await app.close();
    app = undefined;
    // What an older build left: the one credential file (the fixture's identity cipher stores plain JSON).
    const [file] = readdirSync(accounts);
    const {
      version: _v,
      account: _a,
      ...tokens
    } = JSON.parse(readFileSync(join(accounts, file!), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(state, 'gmail-tokens.bin'), JSON.stringify({ version: 1, ...tokens }));
    rmSync(join(accounts, file!));
    // A sign-in in this launch could never complete: resuming proves no consent was asked.
    app = await launch('oauth-pending');
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.listConnectorStatus())
              .find((s) => s.id === 'gmail')
              ?.accounts?.map((a) => [a.key, a.state]),
          ),
        { timeout: 30000 },
      )
      .toEqual([['fixture-user@gmail.com', 'connected']]);
    expect(existsSync(join(state, 'gmail-tokens.bin'))).toBe(false);
    expect(readdirSync(accounts)).toHaveLength(1);
    expect(
      await page.evaluate(
        async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count,
      ),
    ).toBe(6);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
