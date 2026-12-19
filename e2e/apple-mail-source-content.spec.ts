/**
 * Apple Mail Content through the iCloud session in fixture mode (add-browser-session-sources task 17.9): 1 Apple
 * sign-in imports the 3 fixture messages. Content shows them and the file of the read message with no remote load,
 * Keep holds the records over a restart, and Delete removes them.
 *
 * The spec does not wait for the file: the first Apple Calendar run finds no calendar fixture (D10), so the Apple Account
 * goes to needs-update, and the file pass runs only if a later check finds the session again. The file pass is tested
 * in Vitest (`src/connectors/apple-mail/browser`,
 * `src/main/appleMailSourceDriver.test.ts`).
 */
import { openContent } from './helpers/settings';
import { connectAppleFixture, APPLE_FIXTURE_EMAIL } from './helpers/appleBrowserFixture';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const CHECK_MS = 120_000;

test.skip(process.platform !== 'darwin', 'Apple Mail acquisition requires macOS');

for (const fallback of [false, true])
  test(`Apple Mail source Content (${fallback ? 'in-process' : 'utility process'})`, async () => {
    test.setTimeout(300_000);
    const dir = mkdtempSync(join(tmpdir(), 'brief-apple-mail-content-'));
    let app: ElectronApplication | undefined;
    const launch = async (): Promise<Page> => {
      app = await electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        timeout: 30_000,
        env: { ...process.env, BRIEF_APPLE_MAIL_FIXTURE: '1', BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0' },
      });
      const page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      return page;
    };
    const count = (page: Page) =>
      page.evaluate(
        async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count,
      );
    try {
      let page = await launch();
      const state = await connectAppleFixture(app!, page, dir);
      expect(state.status, state.error).toBe('connected');
      await expect.poll(() => count(page), { timeout: CHECK_MS }).toBe(3);
      // The Apple Account's own address is one of the user's own addresses (migration 050).
      const accountsDb = new Database(join(dir, 'brief.db'), { readonly: true });
      expect(accountsDb.prepare('SELECT own_address FROM apple_mail_accounts').all()).toEqual([
        { own_address: APPLE_FIXTURE_EMAIL },
      ]);
      accountsDb.close();
      const remote: string[] = [];
      page.on('request', (request) => {
        if (/^https?:/.test(request.url())) remote.push(request.url());
      });
      await openContent(page);
      await page.getByRole('tab', { name: /Apple Mail/ }).click();
      await expect(page.getByText('3 stored items')).toBeVisible();
      await page.getByRole('link').filter({ hasText: 'Fixture read note' }).first().click();
      await expect(page.getByRole('heading', { name: 'Fixture read note', exact: true })).toBeVisible();
      await expect(page.getByText('fixture.txt', { exact: true })).toBeVisible();
      await expect(page.getByText('A read message.', { exact: true })).toBeVisible();
      await expect(page.evaluate(() => window.brief.attachmentAction('/etc/passwd', 'reveal'))).rejects.toThrow(
        'Invalid argument for attachmentAction',
      );
      const inspectDb = new Database(join(dir, 'brief.db'));
      for (const [i, status] of ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'].entries()) {
        inspectDb
          .prepare(
            "UPDATE apple_mail_messages SET normalized_status=?,context=?,normalized_body=? WHERE title='Fixture read note'",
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

      // Keep: the records stay over a restart.
      const disconnected = await page.evaluate(() =>
        window.brief.disconnectConnector('apple-mail', { retention: 'keep' }),
      );
      expect(disconnected.status, disconnected.error).toBe('not-connected');
      await app!.close();
      app = undefined;
      page = await launch();
      await expect.poll(() => count(page)).toBe(3);

      // Delete: the records go, and stay gone after a restart.
      const deleted = await page.evaluate(() => window.brief.deleteSourceData('apple-mail'));
      expect(deleted.status, deleted.error).toBe('not-connected');
      await expect.poll(() => count(page)).toBe(0);
      await app!.close();
      app = undefined;
      page = await launch();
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
