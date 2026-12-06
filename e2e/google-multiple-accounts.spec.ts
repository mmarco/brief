/**
 * Two Google accounts side by side (add-multiple-google-accounts), through the
 * Gmail fixture's two mailboxes: fixture-user@gmail.com (six messages) and
 * fixture-work@example.com (one message, copying the first). The fake sign-in
 * grants the first mailbox on the first Add Google account and the second on
 * the next. Adds both, sees both in Settings and Content, cancels one while
 * the other keeps its state, relaunches, disconnects one with deletion, and
 * checks the user's own addresses never become Contacts.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';

const ME = 'fixture-user@gmail.com';
const WORK = 'fixture-work@example.com';

test('two Google accounts import side by side, cancel and disconnect on their own, and are never Contacts', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-google-accounts-'));
  let app: ElectronApplication | undefined;
  const launch = () =>
    electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
      timeout: 30_000,
    });
  const read = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const gmail = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.inspectionSummaries())
        .filter((s) => s.source === 'gmail')
        .map((s) => ({ id: s.accountId, label: s.label, count: s.count, enabled: s.enabled })),
    );
  const accountId = async (page: Page, label: string) => (await gmail(page)).find((s) => s.label === label)!.id!;
  const rows = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.map((a) => [a.key, a.state]),
    );
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);

    // Add Google account twice: the first mailbox, then the second beside it.
    await page.evaluate(() => window.brief.connectConnector('gmail', { backfillDays: 365 }));
    await expect.poll(async () => (await gmail(page)).find((s) => s.label === ME)?.count, { timeout: 60_000 }).toBe(6);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(async () => (await gmail(page)).map((s) => [s.label, s.count, s.enabled]).sort(), { timeout: 60_000 })
      .toEqual(
        [
          [WORK, 1, true],
          [ME, 6, true],
        ].sort(),
      );

    // Settings lists each Google account once, each with its own actions.
    await openSettings(page, 'google');
    await expect(page.getByTestId(`account-gmail-${ME}`)).toContainText('6 messages');
    await expect(page.getByTestId(`account-gmail-${WORK}`)).toContainText('1 messages');
    await expect(page.getByTestId(`disconnect-google-${WORK}`)).toBeVisible();
    await expect(page.getByTestId('add-google-account')).toBeVisible();
    // The fixture grants Gmail only: each account offers one Grant access to all for itself.
    await expect(page.getByTestId(`grant-google-${ME}`)).toHaveText('Grant access to all');
    await expect(page.getByTestId(`grant-google-${WORK}`)).toHaveText('Grant access to all');

    // Cancel the work account only; the personal account stays connected.
    const work = await accountId(page, WORK),
      me = await accountId(page, ME);
    await page.evaluate((id) => window.brief.cancelConnect('gmail', { accountId: id }), work);
    await expect
      .poll(() => rows(page))
      .toEqual([
        [ME, 'connected'],
        [WORK, 'paused'],
      ]);

    // Relaunch: the cancelled account stays paused, the other resumes.
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(() => rows(page), { timeout: 30_000 })
      .toEqual([
        [ME, 'connected'],
        [WORK, 'paused'],
      ]);
    expect(read<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', work).enabled).toBe(
      0,
    );

    // Disconnect the work account with deletion: only its message goes, the other keeps importing.
    await openSettings(page, 'google');
    await page.getByTestId(`connect-gmail-${WORK}`).click();
    await expect
      .poll(() => rows(page), { timeout: 30_000 })
      .toEqual([
        [ME, 'connected'],
        [WORK, 'connected'],
      ]);
    await page.getByTestId(`disconnect-google-${WORK}`).click();
    await expect(
      page.getByRole('heading', {
        name: `Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for ${WORK}?`,
      }),
    ).toBeVisible();
    await expect(page.getByTestId('disconnect-dialog-gmail')).toContainText('Other Google accounts keep importing');
    await page.getByTestId('delete-imported-data').check();
    await page.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId(`google-account-${WORK}`)).toHaveCount(0);
    // A deleted account keeps only its identity tombstones: nothing of it is listed as stored.
    await expect
      .poll(async () => (await gmail(page)).filter((s) => s.count > 0).map((s) => [s.label, s.count, s.enabled]))
      .toEqual([[ME, 6, true]]);
    expect(
      read<{ n: number }>("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", work).n,
    ).toBe(0);
    expect(read<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', me).enabled).toBe(1);

    // The user's own address is never a Contact, while a correspondent is one.
    await expect
      .poll(
        () => read<{ n: number }>("SELECT count(*) n FROM contact_identities WHERE identity_value='bob@icloud.com'").n,
        { timeout: 60_000 },
      )
      .toBe(1);
    expect(read<{ n: number }>('SELECT count(*) n FROM contact_identities WHERE identity_value=?', ME).n).toBe(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
