/**
 * The 1 Apple connection of the browser session (add-browser-session-sources task 11.5, D12), end to end with fixtures:
 * the test Chromium, the fixture sign-in page and the fixture iCloud services on loopback hosts. No Apple, no Mail app
 * and no NoteStore.
 *
 *   - BRIEF_APPLE_MAIL_FIXTURE=1 and BRIEF_APPLE_NOTES_FIXTURE=1 select fixture mode: main starts the test Chromium and
 *     the fixture page server, which serves iCloud Mail, Contacts and Notes on the Apple app host.
 *
 * 1 sign-in connects the 4 sources, and Mail and Contacts import. An unread message stays unread. Apple Calendar has no
 * fixture. Its missing service pauses the Calendar reader while the account stays connected.
 * Disconnect of 1 Apple source stops the 4 as 1 group. Spec: browser-session-sources scenarios "Connect Apple Account"
 * and "The identity parses but the changed page does not", source-disconnect-retention "Group Disconnect is accepted
 * atomically".
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { expectFeaturePages, signInInWindow } from './helpers/browserSessionWindow';

const ADDRESS = 'fixture-user@icloud.com';
const APPLE = ['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'] as const;
const CHECK_MS = 120_000;

test.skip(process.platform !== 'darwin', 'Apple account acquisition requires macOS');

interface FixtureControl {
  complete(provider: string, who: { email: string }): void;
  icloud: { mail: { unseen(): number; writes(): string[] } };
}
declare global {
  // eslint-disable-next-line no-var -- the dev-only fixture control that main installs in fixture mode
  var __briefBrowserFixture: FixtureControl | undefined;
}

async function launch(profileDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_APPLE_MAIL_FIXTURE: '1',
      BRIEF_APPLE_NOTES_FIXTURE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

/** The Apple Account's state and, for each Apple source, its accounts, enabled connections and live records. */
function read(profileDir: string) {
  const db = new Database(join(profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    const count = (sql: string, ...args: unknown[]) =>
      db
        .prepare(sql)
        .pluck()
        .get(...args) as number;
    return {
      apple: db.prepare("SELECT state FROM browser_accounts WHERE provider='apple'").pluck().all() as string[],
      accounts: APPLE.map((kind) =>
        count('SELECT count(*) FROM source_accounts WHERE source=? AND account_key=?', kind, ADDRESS),
      ),
      enabled: APPLE.map((kind) =>
        count(
          'SELECT count(*) FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source=? AND c.enabled=1',
          kind,
        ),
      ),
      live: Object.fromEntries(
        APPLE.map((kind) => [kind, count("SELECT count(*) FROM source_records WHERE kind=? AND state='live'", kind)]),
      ) as Record<(typeof APPLE)[number], number>,
    };
  } finally {
    db.close();
  }
}

/** The id of the Apple Calendar source account. */
function calendarAccount(profileDir: string): string {
  const db = new Database(join(profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db
      .prepare("SELECT id FROM source_accounts WHERE source='apple-calendar' AND account_key=?")
      .pluck()
      .get(ADDRESS) as string;
  } finally {
    db.close();
  }
}

test('1 Apple sign-in connects the 4 Apple sources, and 1 Disconnect stops the 4', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;
    const unseen = () => running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.unseen());
    let unreadBefore = 0;

    // 1. Connect Apple Mail: the user signs in once in the visible window, then closes it. The fixture control exists
    // once the browser session started.
    const connected = page.evaluate(() => window.brief.connectConnector('apple-mail'));
    void connected.catch(() => undefined);
    const takeover = page.getByTestId('browser-sign-in-takeover');
    await expect(takeover.getByRole('heading')).toHaveText('Finish signing in', { timeout: 60_000 });
    await expect(takeover).toContainText('Sign in to your Apple Account in Chrome.');
    await signInInWindow(profile.profileDir, async () => {
      unreadBefore = await unseen();
      await running.evaluate((_e, email) => globalThis.__briefBrowserFixture!.complete('apple', { email }), ADDRESS);
    });
    expect((await connected).error).toBeUndefined();
    await expect(takeover).toHaveCount(0);
    expect(unreadBefore).toBeGreaterThan(0);

    // 2. The 4 sources have 1 account each, keyed by the Apple Account, and Mail and Contacts import.
    await expect
      .poll(
        () => {
          const r = read(profile.profileDir);
          return { accounts: r.accounts, mail: r.live['apple-mail'], contacts: r.live['apple-contacts'] };
        },
        { timeout: CHECK_MS },
      )
      .toEqual({ accounts: [1, 1, 1, 1], mail: 3, contacts: 2 });

    // 3. The import is read-only: the unread message stays unread, and nothing was written at the fixture iCloud Mail.
    expect(await unseen()).toBe(unreadBefore);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.writes())).toEqual([]);

    // The missing Calendar service leaves the other readers and the shared sign-in available.
    const calendar = calendarAccount(profile.profileDir);
    const calendarHealth = () =>
      page.evaluate(
        async (id) => (await window.brief.listSourceSyncStatus()).find((row) => row.accountId === id),
        calendar,
      );
    await expect.poll(calendarHealth, { timeout: CHECK_MS }).toMatchObject({ errorCode: 'source-needs-update' });
    await expectFeaturePages(profile.profileDir, 6);
    expect(read(profile.profileDir).apple).toEqual(['connected']);
    expect(read(profile.profileDir).live['apple-calendar']).toBe(0);
    expect(await page.evaluate((id) => window.brief.retrySourceRead(id), calendar)).toBe(true);

    // 5. Disconnect of 1 Apple source stops the 4 as 1 group, and keeps their records.
    const state = await page.evaluate(() => window.brief.disconnectConnector('apple-contacts', { retention: 'keep' }));
    expect(state.error).toBeUndefined();
    await expect.poll(() => read(profile.profileDir).enabled, { timeout: CHECK_MS }).toEqual([0, 0, 0, 0]);
    expect(read(profile.profileDir).live['apple-mail']).toBe(3);
    // The Apple Account is released: it was the last browser account, so Chrome stops and the profile with Apple's
    // site data goes. Nothing is ended at Apple.
    await expect.poll(() => read(profile.profileDir).apple, { timeout: CHECK_MS }).toEqual([]);
    await expect.poll(() => existsSync(join(profile.profileDir, 'browser-profile')), { timeout: CHECK_MS }).toBe(false);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
