/**
 * Keep/delete Disconnect for the sources on the new model (Gmail, iMessage),
 * through the real Settings dialog, against the Gmail and iMessage fixtures.
 * Required: this is new behavior, not a legacy consumer.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, cpSync, chmodSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { denyOwnedDirectoryDeletion } from '../tests/fixtures/file-read-denial';
import { openSettings } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';

const SAVED_CHAT_NOTICE =
  'All retained source versions and Ask source evidence in this scope will be deleted. Saved questions and answers remain; citations will show Deleted from Brief.';

/** Disconnect… of the Messages account: the account block's own action (clarify-source-connection-settings D3). */
const imessageDisconnect = (page: Page) => page.locator('[data-testid^="disconnect-account-"]');
test('Disconnect keeps data by default, deletes only when chosen, and finishes a failed cleanup on retry', async () => {
  test.skip(
    process.platform !== 'darwin',
    'Native Messages reconnect and POSIX cleanup run on Mac; Windows has the equivalent Gmail/retained-data case below.',
  );
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-retention-'));
  const attachments = join(dir, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  const originals = readdirSync(attachments, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
  const digest = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
  const before = originals.map(digest);
  const anchor = String(Date.now());
  let app: ElectronApplication | undefined;
  const launch = () =>
    electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: anchor,
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
      },
    });
  const query = <T>(sql: string): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get() as T;
    } finally {
      db.close();
    }
  };
  const n = (sql: string) => query<{ n: number }>(sql).n;
  const summary = (page: Page, source: string) =>
    page.evaluate(async (s) => (await window.brief.inspectionSummaries()).find((x) => x.source === s), source);
  const status = (page: Page, id: string) =>
    page.evaluate(async (s) => (await window.brief.listConnectorStatus()).find((x) => x.id === s), id);
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    // Connect opens the Google sign-in window of the browser session; the fixture user signs in there.
    await connectGoogleFixture(app, page, dir);
    await expect.poll(async () => (await summary(page, 'gmail'))?.phase, { timeout: 30_000 }).toBe('complete');
    await expect.poll(async () => (await summary(page, 'imessage'))?.pendingAttachments, { timeout: 30_000 }).toBe(0);
    const ids = query<{ ids: string }>(
      'SELECT group_concat(record_id) ids FROM (SELECT record_id FROM imessage_messages ORDER BY record_id)',
    ).ids;

    // A missing choice never deletes.
    await expect(
      page.evaluate(() => (window.brief.disconnectConnector as (id: string) => Promise<unknown>)('imessage')),
    ).rejects.toThrow('Choose whether to keep or delete');
    expect((await status(page, 'imessage'))?.status).toBe('connected');

    // Cancel changes nothing, and the next dialog starts with deletion off again.
    await openSettings(page, 'apple');
    await page
      .getByTestId('settings-apple-mac')
      .getByRole('button', { name: /^Account actions for / })
      .click();
    await imessageDisconnect(page).click();
    await expect(page.getByTestId('delete-imported-data')).not.toBeChecked();
    await expect(page.getByText(SAVED_CHAT_NOTICE)).toHaveCount(0);
    await page.getByTestId('delete-imported-data').check();
    await expect(page.getByText(SAVED_CHAT_NOTICE)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect((await status(page, 'imessage'))?.status).toBe('connected');
    await page
      .getByTestId('settings-apple-mac')
      .getByRole('button', { name: /^Account actions for / })
      .click();
    await imessageDisconnect(page).click();
    await expect(page.getByTestId('delete-imported-data')).not.toBeChecked();

    // Keep: acquisition stops, the messages and copies stay browsable.
    await page.getByTestId('confirm-disconnect').click();
    // A disconnected iMessage account with kept data shows as its own account block (since #314).
    // The account block's own parts carry test ids with the same prefix: the block is the section.
    await expect(page.locator('section[data-testid^="retained-account-imessage-"]')).toBeVisible();
    expect(await summary(page, 'imessage')).toMatchObject({ count: 42, enabled: false, storedAttachments: 2 });
    expect((await status(page, 'gmail'))?.status).toBe('connected');

    // Restart: still disconnected, nothing re-acquired, nothing lost.
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect.poll(async () => (await status(page, 'gmail'))?.status, { timeout: 30_000 }).toBe('connected');
    expect((await status(page, 'imessage'))?.status).toBe('not-connected');
    expect(await summary(page, 'imessage')).toMatchObject({ count: 42, enabled: false });

    // Reconnect keeps every identity and replays unchanged messages without new revisions.
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    expect(
      query<{ ids: string }>(
        'SELECT group_concat(record_id) ids FROM (SELECT record_id FROM imessage_messages ORDER BY record_id)',
      ).ids,
    ).toBe(ids);
    expect(
      n(
        "SELECT count(*) n FROM source_records r JOIN source_accounts a ON a.id=r.account_id WHERE a.source='imessage' AND r.revision<>1",
      ),
    ).toBe(0);

    // Keep Gmail: acquisition stops and the messages stay. The browser session has no Google credential file, and no
    // Gmail Keep step can be made to fail from outside: a failed Keep and its replay are unit-tested in
    // src/main/sourceRetention.test.ts ("replays failed keep without deleting records").
    const gmailCount = n('SELECT count(*) n FROM gmail_messages');
    const gmailAccount = (await summary(page, 'gmail'))!.accountId!;
    const kept = await page.evaluate(
      (accountId) => window.brief.disconnectConnector('gmail', { retention: 'keep', accountId }),
      gmailAccount,
    );
    expect(kept.pendingRetention ?? []).toEqual([]);
    expect(n('SELECT count(*) n FROM gmail_messages')).toBe(gmailCount);
    // Connect again: the Keep released the account's browser session, so the user signs in again.
    await connectGoogleFixture(app, page, dir);
    await expect.poll(async () => (await summary(page, 'gmail'))?.phase, { timeout: 30_000 }).toBe('complete');
    expect(n('SELECT count(*) n FROM gmail_messages')).toBe(gmailCount);

    // Delete Gmail with the notice; iMessage is untouched.
    await openSettings(page, 'google');
    await page.getByTestId('google-account-fixture-user@gmail.com-menu').click();
    await page.getByTestId('disconnect-google-fixture-user@gmail.com').click();
    // One sign-in per Google account: the dialog names the account and every Google source.
    await expect(
      page.getByRole('heading', {
        name: 'Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for fixture-user@gmail.com?',
      }),
    ).toBeVisible();
    // On the browser session the 4 stop together and nothing is signed out at Google (browser-session D11).
    await expect(page.getByTestId('disconnect-dialog-gmail')).toContainText(
      "This Google account's Gmail, Google Calendar, Google Contacts and Google Drive stop.",
    );
    await expect(page.getByTestId('disconnect-dialog-gmail')).toContainText('Brief does not sign you out of Google.');
    await page.getByTestId('delete-imported-data').check();
    await expect(page.getByTestId('saved-chat-notice')).toHaveText(SAVED_CHAT_NOTICE);
    await page.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId('account-gmail-fixture-user@gmail.com')).toHaveCount(0);
    await expect(page.getByTestId('add-google-account')).toBeVisible();
    expect((await status(page, 'google-calendar'))?.status).toBe('not-connected');
    expect(n('SELECT count(*) n FROM gmail_messages')).toBe(0);
    expect((await status(page, 'imessage'))?.status).toBe('connected');
    expect(n('SELECT count(*) n FROM imessage_messages')).toBe(42);

    // Keep iMessage, then delete the retained data later; a file removal that fails
    // leaves cleanup pending and hidden from Content until a retry finishes it.
    await page.getByTestId('settings-section-apple').click();
    await page
      .getByTestId('settings-apple-mac')
      .getByRole('button', { name: /^Account actions for / })
      .click();
    await imessageDisconnect(page).click();
    await page.getByTestId('confirm-disconnect').click();
    await page
      .locator('section[data-testid^="retained-account-imessage-"]')
      .getByRole('button', { name: /^Account actions for / })
      .click();
    await expect(page.locator('[data-testid^="delete-account-"]')).toBeVisible();
    const accountDir = join(dir, 'source-files', 'imessage', readdirSync(join(dir, 'source-files', 'imessage'))[0]!);
    chmodSync(accountDir, 0o500);
    await page.locator('[data-testid^="delete-account-"]').click();
    await expect(page.getByTestId('saved-chat-notice')).toBeVisible();
    await page.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId('retry-retention-imessage')).toHaveText('Retry deletion');
    expect(n('SELECT count(*) n FROM imessage_messages')).toBe(0);
    expect(await summary(page, 'imessage')).toMatchObject({ phase: 'cleanup-pending', count: 0 });
    chmodSync(accountDir, 0o700);
    await page.getByTestId('retry-retention-imessage').click();
    await expect(page.getByTestId('pending-retention-imessage')).toHaveCount(0);
    // The account block stays; with no data left it offers no deletion.
    await expect(
      page.locator('[data-testid^="retained-account-imessage-"] [data-testid^="delete-account-"]'),
    ).toHaveCount(0);
    expect(readdirSync(accountDir)).toEqual([]);
    expect(n('SELECT count(*) n FROM imessage_file_cleanup')).toBe(0);
    expect((await summary(page, 'imessage'))?.phase).toBe('not-imported');
    // Originals in the Messages attachments folder were only ever read.
    expect(originals.map(digest)).toEqual(before);
  } finally {
    try {
      chmodSync(join(dir, 'connector-state'), 0o700);
    } catch {
      /* absent */
    }
    try {
      chmodSync(join(dir, 'source-files', 'imessage'), 0o700);
    } catch {
      /* absent */
    }
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows Gmail Keep cleanup retries after restart and Delete preserves retained Messages originals', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows retention and DACL acceptance.');
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  const attachments = join(dir, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  await seedRetainedAppleFixtures(dir, { imessage: true, attachmentsRoot: attachments });
  const originals = readdirSync(attachments, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const originalHashes = originals.map(digest);
  let app: ElectronApplication | undefined;
  let restoreCredentials: (() => void) | undefined;
  const read = <T>(sql: string): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all() as T[];
    } finally {
      db.close();
    }
  };
  const count = (table: string): number => read<{ n: number }>('SELECT count(*) n FROM ' + table)[0]!.n;
  const launch = async () => {
    app = await electron.launch({
      args: ['.', '--user-data-dir=' + dir],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  try {
    let page = await launch();
    await expect(page.evaluate(() => window.brief.connectConnector('imessage'))).rejects.toThrow(
      'source-platform-unsupported',
    );
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect.poll(() => count('gmail_messages'), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'gmail')
            ?.pendingAttachments,
        { timeout: 30_000 },
      )
      .toBe(0);
    const ids = read<{ record_id: string }>('SELECT record_id FROM gmail_messages ORDER BY record_id');
    const accountId = read<{ id: string }>("SELECT id FROM source_accounts WHERE source='gmail'")[0]!.id;
    const credentials = join(dir, 'connector-state/google-accounts');
    expect(count('imessage_messages')).toBe(42);
    await expect(
      page.evaluate(() => (window.brief.disconnectConnector as (id: string) => Promise<unknown>)('gmail')),
    ).rejects.toThrow('Choose whether to keep or delete');
    await openSettings(page, 'google');
    await page.getByTestId('google-account-fixture-user@gmail.com-menu').click();
    await page.getByTestId('disconnect-google-fixture-user@gmail.com').click();
    await expect(page.getByTestId('delete-imported-data')).not.toBeChecked();
    await page.getByTestId('delete-imported-data').check();
    await expect(page.getByTestId('saved-chat-notice')).toHaveText(SAVED_CHAT_NOTICE);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByTestId('google-account-fixture-user@gmail.com-menu').click();
    await page.getByTestId('disconnect-google-fixture-user@gmail.com').click();
    await expect(page.getByTestId('delete-imported-data')).not.toBeChecked();
    restoreCredentials = denyOwnedDirectoryDeletion(credentials);
    await page.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId('pending-retention-gmail')).toContainText('Imported data is kept');
    expect(count('gmail_messages')).toBe(ids.length);
    await app!.close();
    app = undefined;
    page = await launch();
    await openSettings(page, 'google');
    await expect(page.getByTestId('retry-retention-gmail')).toHaveText('Retry disconnection');
    await expect(
      page.evaluate(() => window.brief.connectConnector('google-calendar', { accountKey: 'fixture-user@gmail.com' })),
    ).rejects.toThrow('disconnect-pending');
    restoreCredentials();
    restoreCredentials = undefined;
    await page.getByTestId('retry-retention-gmail').click();
    await expect(page.getByTestId('pending-retention-gmail')).toHaveCount(0);
    expect(readdirSync(credentials)).toEqual([]);
    expect(read<{ record_id: string }>('SELECT record_id FROM gmail_messages ORDER BY record_id')).toEqual(ids);
    await page.evaluate(() => window.brief.connectConnector('gmail', { accountKey: 'fixture-user@gmail.com' }));
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'gmail')?.phase,
        { timeout: 30_000 },
      )
      .toBe('complete');
    expect(read<{ record_id: string }>('SELECT record_id FROM gmail_messages ORDER BY record_id')).toEqual(ids);
    await openSettings(page, 'google');
    await page.getByTestId('google-account-fixture-user@gmail.com-menu').click();
    await page.getByTestId('disconnect-google-fixture-user@gmail.com').click();
    await page.getByTestId('delete-imported-data').check();
    await expect(page.getByTestId('saved-chat-notice')).toHaveText(SAVED_CHAT_NOTICE);
    await page.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId('account-gmail-fixture-user@gmail.com')).toHaveCount(0);
    expect(count('gmail_messages')).toBe(0);
    expect(readdirSync(credentials)).toEqual([]);
    expect(count('imessage_messages')).toBe(42);
    const removed = await page.evaluate(() => window.brief.deleteSourceData('imessage'));
    expect(removed.status, removed.error).toBe('not-connected');
    expect(count('imessage_messages')).toBe(0);
    expect(count('imessage_file_cleanup')).toBe(0);
    expect(originals.map(digest)).toEqual(originalHashes);
    expect(accountId).toBeTruthy();
  } finally {
    restoreCredentials?.();
    await app?.close();
    ownedProfile.cleanup();
  }
});
