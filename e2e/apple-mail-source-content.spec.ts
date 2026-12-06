import { openContent } from './helpers/settings';
import { assertAttachmentNames } from './helpers/attachmentNames';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

for (const fallback of [false, true])
  test(`Apple Mail root discovery, blocked restart and changed-device Reimport (${fallback ? 'in-process' : 'utility process'})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-mail-root-recovery-'));
    let app: ElectronApplication | undefined;
    const launch = () =>
      launchServices(dir, {
        BRIEF_APPLE_MAIL_FIXTURE: '1',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0',
      });
    const read = (sql: string) => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
      try {
        return db.prepare(sql).all();
      } finally {
        db.close();
      }
    };
    try {
      app = await launch();
      let page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      expect((await page.evaluate(() => window.brief.connectConnector('apple-mail'))).status).toBe('connected');
      await expect.poll(() => read('SELECT count(*) n FROM apple_mail_messages')).toEqual([{ n: 3 }]);
      await expect
        .poll(() => read("SELECT count(*) n FROM apple_mail_messages WHERE body_status='ok'"))
        .toEqual([{ n: 3 }]);
      const retained = read("SELECT record_id FROM apple_mail_messages WHERE title='Q3 launch sync'") as {
        record_id: string;
      }[];
      const retainedId = retained[0]!.record_id;
      const expectRetainedReadable = async () => {
        expect(await page.evaluate((id) => window.brief.inspectContent(id), retainedId)).toMatchObject({
          title: 'Q3 launch sync',
          bodyMd: expect.stringContaining('Fixture message body'),
        });
      };
      const original = read('SELECT epoch FROM apple_mail_stores WHERE active=1');
      await app.close();
      app = undefined;
      const index = new Database(join(dir, 'fixtures/apple-mail/V10/MailData/Envelope Index'));
      index.exec(
        "INSERT INTO mailboxes(url) VALUES('ews://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/'),('ews://ROOT-ONLY/')",
      );
      index.close();
      const blocked = new Database(join(dir, 'brief.db'));
      blocked.exec(
        "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='mail-account-unavailable',last_success_at=10",
      );
      blocked.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await expect
        .poll(() => read('SELECT error_code,blocked_reason FROM source_sync_schedule'))
        .toEqual([{ error_code: null, blocked_reason: null }]);
      expect(read('SELECT epoch FROM apple_mail_stores WHERE active=1')).toEqual(original);
      expect(read('SELECT count(*) n FROM apple_mail_accounts')).toEqual([{ n: 1 }]);
      expect(read('SELECT count(*) n FROM apple_mail_messages')).toEqual([{ n: 3 }]);
      await expectRetainedReadable();
      const later = new Database(join(dir, 'fixtures/apple-mail/V10/MailData/Envelope Index'));
      later.exec(`INSERT INTO messages(ROWID,message_id,sender,subject,date_received,mailbox,deleted,flags,read,flagged)
        SELECT 1000,1000,sender,subject,date_received,mailbox,0,0,0,0 FROM messages WHERE ROWID=1`);
      later.close();
      const due = new Database(join(dir, 'brief.db'));
      due.exec('UPDATE source_sync_schedule SET next_eligible_at=0');
      due.close();
      // Changing the owned fixture's due time does not re-arm an existing timer.
      // Exercise the normal wake path rather than waiting for the five-minute cadence.
      await app.evaluate(({ powerMonitor }) => {
        powerMonitor.emit('suspend');
        powerMonitor.emit('resume');
      });
      await expect
        .poll(() => read('SELECT count(*) n FROM apple_mail_messages'), { timeout: 20_000 })
        .toEqual([{ n: 4 }]);
      await app.close();
      app = undefined;
      const changed = new Database(join(dir, 'brief.db'));
      changed.exec("UPDATE apple_mail_stores SET device='owned-changed-device' WHERE active=1");
      changed.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'apple-mail')?.error,
          ),
        )
        .toContain('mail-store-reimport-required');
      expect(read('SELECT epoch FROM apple_mail_stores WHERE active=1')).toEqual(original);
      expect(read('SELECT count(*) n FROM apple_mail_messages')).toEqual([{ n: 4 }]);
      await expectRetainedReadable();
      expect((await page.evaluate(() => window.brief.connectConnector('apple-mail'))).status).toBe('connected');
      expect(read('SELECT epoch FROM apple_mail_stores WHERE active=1')).not.toEqual(original);
      expect(read('SELECT count(*) n FROM apple_mail_messages')).toEqual([{ n: 8 }]);
      expect(read('SELECT count(*) n FROM apple_mail_stores WHERE active=0')).toEqual([{ n: 1 }]);
      await expectRetainedReadable();
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

for (const fallback of [false, true])
  test(`Apple Mail source Content and files (${fallback ? 'in-process' : 'utility process'})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-apple-mail-content-'));
    let app: ElectronApplication | undefined;
    const launch = () =>
      launchServices(dir, {
        BRIEF_APPLE_MAIL_FIXTURE: '1',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0',
      });
    try {
      app = await launch();
      let page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      const state = await page.evaluate(() => window.brief.connectConnector('apple-mail'));
      expect(state.status, state.error).toBe('connected');
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const s = (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail');
            return { count: s?.count, pending: s?.pendingAttachments, phase: s?.phase };
          }),
        )
        .toEqual({ count: 3, pending: 0, phase: 'complete' });
      await assertAttachmentNames(app, page, dir, 'apple-mail');
      // The account's own address, from the fixture's Accounts database beside its Mail store,
      // is one of the user's own addresses (migration 050).
      const accountsDb = new Database(join(dir, 'brief.db'), { readonly: true });
      expect(accountsDb.prepare('SELECT own_address FROM apple_mail_accounts').all()).toEqual([
        { own_address: 'fixture-user@icloud.example' },
      ]);
      accountsDb.close();
      const remote: string[] = [];
      page.on('request', (request) => {
        if (/^https?:/.test(request.url())) remote.push(request.url());
      });
      await openContent(page);
      await page.getByRole('tab', { name: /Apple Mail/ }).click();
      await expect(page.getByText('3 stored items')).toBeVisible();
      await page.getByRole('link').filter({ hasText: 'Q3 launch sync' }).first().click();
      await expect(page.getByRole('heading', { name: 'Q3 launch sync', exact: true })).toBeVisible();
      await expect(page.getByText('test.pdf', { exact: true })).toBeVisible();
      // Each ready file is a chip whose menu holds Reveal and Save a copy (unify-inbox-reader-headers D4).
      await expect(page.getByRole('button', { name: 'File actions' })).toHaveCount(2);
      await expect(page.getByText('Fixture message body', { exact: true })).toBeVisible();
      await expect(page.evaluate(() => window.brief.attachmentAction('/etc/passwd', 'reveal'))).rejects.toThrow(
        'Invalid argument for attachmentAction',
      );
      const inspectDb = new Database(join(dir, 'brief.db'));
      const file = inspectDb
        .prepare(
          "SELECT a.id,d.relative_path FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id JOIN apple_mail_messages m ON m.record_id=a.record_id WHERE m.title='Q3 launch sync' AND a.filename='test.pdf'",
        )
        .get() as {
        id: string;
        relative_path: string;
      };
      rmSync(join(dir, 'source-files/apple-mail', file.relative_path));
      await page.reload();
      await expect(page.getByRole('button', { name: 'Retry download' })).toBeVisible();
      await page.getByRole('button', { name: 'Retry download' }).click();
      // Each ready file is a chip whose menu holds Reveal and Save a copy (unify-inbox-reader-headers D4).
      await expect(page.getByRole('button', { name: 'File actions' })).toHaveCount(2);
      inspectDb
        .prepare("UPDATE apple_mail_attachment_downloads SET state='pending' WHERE attachment_id=?")
        .run(file.id);
      await page.reload();
      await page.getByRole('button', { name: 'Cancel download' }).click();
      await expect(page.getByRole('button', { name: 'Retry download' })).toBeVisible();
      await page.getByRole('button', { name: 'Retry download' }).click();
      // Each ready file is a chip whose menu holds Reveal and Save a copy (unify-inbox-reader-headers D4).
      await expect(page.getByRole('button', { name: 'File actions' })).toHaveCount(2);
      for (const [i, status] of ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'].entries()) {
        inspectDb
          .prepare(
            "UPDATE apple_mail_messages SET normalized_status=?,context=?,normalized_body=? WHERE title='Q3 launch sync'",
          )
          .run(
            status,
            ['personal', 'work', 'ambiguous'][i % 3],
            '<script>window.mailXss=1</script>\n\nSafe text ![tracker](https://tracker.invalid/image)',
          );
        await page.reload();
        await expect(page.getByTestId('content-body')).toHaveAttribute('data-body-status', status);
        expect(await page.evaluate(() => Reflect.get(window, 'mailXss'))).toBeUndefined();
        expect(await page.locator('[data-testid=content-body] img').count()).toBe(0);
      }
      expect(remote).toEqual([]);
      inspectDb.close();
      await page.getByRole('button', { name: '← Content', exact: true }).click();
      await expect(page.getByText('3 stored items')).toBeVisible();
      const sourceFixture = new Database(join(dir, 'fixtures/apple-mail/V10/MailData/Envelope Index'));
      sourceFixture.exec(`WITH RECURSIVE n(x) AS (VALUES(1000) UNION ALL SELECT x+1 FROM n WHERE x<1200)
                INSERT INTO messages(ROWID,message_id,sender,date_received,mailbox,deleted,flags,read,flagged)
                SELECT x,x,1,(SELECT date_received FROM messages WHERE ROWID=1),(SELECT mailbox FROM messages WHERE ROWID=1),0,0,0,0 FROM n;
                INSERT INTO recipients(message,address,type,position) VALUES(1200,1,9,0)`);
      expect((await page.evaluate(() => window.brief.connectConnector('apple-mail'))).status).toBe('error');
      const partial = (await page.evaluate(() => window.brief.inspectionSummaries())).find(
        (s) => s.source === 'apple-mail',
      );
      expect(partial).toMatchObject({ count: 200, phase: 'error' });
      sourceFixture.exec('DELETE FROM recipients WHERE message=1200');
      sourceFixture.close();
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count,
          ),
        )
        .toBe(204);
      await assertAttachmentNames(app, page, dir, 'apple-mail');
      const beforeKeep = new Database(join(dir, 'brief.db'), { readonly: true });
      const retainedFile = beforeKeep
        .prepare(
          "SELECT relative_path FROM apple_mail_attachment_downloads WHERE attachment_id=? AND state='downloaded'",
        )
        .get(file.id) as { relative_path: string } | undefined;
      beforeKeep.close();
      expect(retainedFile).toBeDefined();
      const retainedPath = join(dir, 'source-files/apple-mail', retainedFile!.relative_path);
      expect(existsSync(retainedPath)).toBe(true);
      const disconnected = await page.evaluate(() =>
        window.brief.disconnectConnector('apple-mail', { retention: 'keep' }),
      );
      expect(disconnected.status).toBe('not-connected');
      expect(disconnected.revokeUrl).toContain('Privacy_AllFiles');
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count,
          ),
        )
        .toBe(204);
      expect(existsSync(retainedPath)).toBe(true);
      const deleted = await page.evaluate(() => window.brief.deleteSourceData('apple-mail'));
      expect(deleted.status, deleted.error).toBe('not-connected');
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count,
          ),
        )
        .toBe(0);
      expect(existsSync(retainedPath)).toBe(false);
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      expect(
        (await page.evaluate(() => window.brief.inspectionSummaries()))
          .filter((s) => s.source === 'apple-mail')
          .every((s) => !s.enabled && s.count === 0),
      ).toBe(true);
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

// Native Apple acquisition is macOS-only; retained readers and pure source contracts stay covered on Windows.
test.skip(process.platform !== 'darwin', 'Apple-only acquisition integration requires macOS');
