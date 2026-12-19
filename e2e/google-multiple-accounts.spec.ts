/**
 * Two Google accounts side by side (add-multiple-google-accounts), on the browser path with fixture pages
 * (add-browser-session-sources task 17.1): fixture-user@gmail.com (4 messages) and fixture-work@example.com (2
 * messages). The user signs in to each in the visible window. Adds both, sees both in Settings and Content, cancels one
 * while the other keeps its state, disconnects one with deletion, checks the user's own addresses never become
 * Contacts, and relaunches with a cancelled account.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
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
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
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
  const rows = async (page: Page) => {
    try {
      return await page.evaluate(async () =>
        (await window.brief.listConnectorStatus())
          .find((s) => s.id === 'gmail')
          ?.accounts?.map((a) => [a.key, a.state]),
      );
    } catch (error) {
      // A status read can overlap an import or account change. Let the poll retry that read.
      if (error instanceof Error && error.message.endsWith('source-status-unavailable')) return undefined;
      throw error;
    }
  };
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);

    // Add Google account twice: the first mailbox, then the second beside it.
    await connectGoogleFixture(app, page, dir, ME, { backfillDays: 365 });
    await expect.poll(async () => (await gmail(page)).find((s) => s.label === ME)?.count, { timeout: 60_000 }).toBe(4);
    await connectGoogleFixture(app, page, dir, WORK);
    await expect
      .poll(async () => (await gmail(page)).map((s) => [s.label, s.count, s.enabled]).sort(), { timeout: 60_000 })
      .toEqual(
        [
          [WORK, 2, true],
          [ME, 4, true],
        ].sort(),
      );
    await expect
      .poll(() => rows(page), { timeout: 60_000 })
      .toEqual([
        [ME, 'connected'],
        [WORK, 'connected'],
      ]);

    // Settings lists each Google account once, each with its own actions.
    await openSettings(page, 'google', { readyAction: 'add-google-account' });
    // The row's count can differ from the stored count above while the import runs, so only its form is checked.
    await expect(page.getByTestId(`account-gmail-${ME}`)).toContainText(/\d+ messages/);
    await expect(page.getByTestId(`account-gmail-${WORK}`)).toContainText(/\d+ messages/);
    await expect(page.getByTestId(`google-account-${WORK}-menu`)).toBeVisible();
    await expect(page.getByTestId('add-google-account')).toBeVisible();

    // Cancel the work account only: it stops and keeps its messages; the personal account stays connected.
    const work = await accountId(page, WORK),
      me = await accountId(page, ME);
    await page.evaluate((id) => window.brief.cancelConnect('gmail', { accountId: id }), work);
    await expect
      .poll(() => rows(page))
      .toEqual([
        [ME, 'connected'],
        [WORK, 'disconnected-retained'],
      ]);
    expect(read<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', work).enabled).toBe(
      0,
    );

    // Connect the work account again: its session is still signed in, so no window opens.
    await page.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), WORK);
    await expect
      .poll(() => rows(page), { timeout: 30_000 })
      .toEqual([
        [ME, 'connected'],
        [WORK, 'connected'],
      ]);

    // Disconnect the work account with deletion: only its messages go, the other keeps importing.
    await page.getByTestId(`google-account-${WORK}-menu`).click();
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
      .toEqual([[ME, 4, true]]);
    expect(
      read<{ n: number }>("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", work).n,
    ).toBe(0);
    expect(read<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', me).enabled).toBe(1);

    // The user's own address is never a Contact, while a correspondent is one.
    await expect
      .poll(
        () => read<{ n: number }>("SELECT count(*) n FROM contact_identities WHERE identity_value='ana@example.com'").n,
        { timeout: 60_000 },
      )
      .toBe(1);
    expect(read<{ n: number }>('SELECT count(*) n FROM contact_identities WHERE identity_value=?', ME).n).toBe(0);

    // A cancelled account stays stopped across a relaunch, with its messages.
    await page.evaluate((id) => window.brief.cancelConnect('gmail', { accountId: id }), me);
    await expect.poll(() => rows(page)).toEqual([[ME, 'disconnected-retained']]);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect.poll(() => rows(page), { timeout: 30_000 }).toEqual([[ME, 'disconnected-retained']]);
    expect(read<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', me).enabled).toBe(0);
    expect((await gmail(page)).find((s) => s.label === ME)?.count).toBe(4);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
