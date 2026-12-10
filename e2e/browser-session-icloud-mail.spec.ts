/**
 * iCloud Mail through the browser session (add-browser-session-sources task 10.5), end to end with fixtures: the test
 * Chromium, the fixture sign-in page and the fixture iCloud Mail service on loopback hosts. No Apple and no Mail app.
 *
 *   - BRIEF_APPLE_MAIL_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *
 * The Apple Account signs in through the visible window, the import reads the fixture mail and leaves the unread
 * message unread, and the composer saves a draft to iCloud Mail and sends it past Undo; Sent Messages confirms it.
 * Spec: browser-session-sources scenario "Connect Apple Account", email-compose "Apple Mail composition uses the iCloud
 * Mail session".
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { signInInWindow } from './helpers/browserSessionWindow';
import { addRecipient } from './helpers/emailComposeFixture';

const ADDRESS = 'fixture-user@icloud.com';
const CHECK_MS = 120_000;

interface FixtureControl {
  complete(provider: string, who: { email: string }): void;
  icloud: {
    mail: {
      unseen(): number;
      writes(): string[];
      messages(folder: string): Array<{ uid: number; subject: string; seen: boolean }>;
    };
  };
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
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1600, height: 1000 });
  return { app, page };
}

/** Read-only facts of the profile: the iCloud Mail account, its own address and its live messages. */
function facts(profileDir: string): { id: string | null; ownAddress: string | null; live: number } {
  const db = new Database(join(profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    const account = db
      .prepare(
        `SELECT a.id id, m.own_address own FROM source_accounts a LEFT JOIN apple_mail_accounts m ON m.account_id=a.id
        WHERE a.source='apple-mail' AND a.account_key=?`,
      )
      .get(ADDRESS) as { id: string; own: string | null } | undefined;
    const live = db
      .prepare("SELECT count(*) FROM source_records WHERE kind='apple-mail' AND state='live'")
      .pluck()
      .get() as number;
    return { id: account?.id ?? null, ownAddress: account?.own ?? null, live };
  } finally {
    db.close();
  }
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);
const composer = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const status = (region: ReturnType<typeof composer>) => region.locator('.mail-composer__status [role="status"]');

test('iCloud Mail connects, imports without marking read, and saves and sends a draft', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;
    const mail = () => running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.writes());
    let unreadBefore = 0;

    // 1. Connect: the user signs in once in the visible window, then closes it.
    const connected = page.evaluate(() => window.brief.connectConnector('apple-mail'));
    await signInInWindow(profile.profileDir, async () => {
      unreadBefore = await running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.unseen());
      await running.evaluate((_e, email) => globalThis.__briefBrowserFixture!.complete('apple', { email }), ADDRESS);
    });
    expect((await connected).error).toBeUndefined();

    // 2. Import: the 3 fixture messages, the From address recorded, the unread message still unread, nothing written.
    await expect
      .poll(() => facts(profile.profileDir), { timeout: CHECK_MS })
      .toMatchObject({ ownAddress: ADDRESS, live: 3 });
    expect(unreadBefore).toBeGreaterThan(0);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.unseen())).toBe(unreadBefore);
    expect(await mail()).toEqual([]);

    // Apple Calendar has no fixture (D10) and is on the browser path by default since task 17.9: its first run moves the
    // Apple Account to needs-update, and the compose writer then refuses the account. So the spec waits for that run,
    // holds the Calendar check back and does the user's Check again on Apple Mail until the Apple Account is connected.
    // The hold is a block of its own cause: Check again runs the read of the source that stopped the account (D7), and
    // Calendar has no fixture page, so Calendar must not be that source.
    const id = facts(profile.profileDir).id!;
    let calendarRan = false;
    await expect
      .poll(
        async () => {
          const db = new Database(join(profile.profileDir, 'brief.db'));
          let state: string | undefined;
          try {
            db.prepare(
              "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='held-by-test',next_eligible_at=? WHERE account_id IN (SELECT id FROM source_accounts WHERE source='apple-calendar')",
            ).run(Date.now() + 86_400_000);
            state = db
              .prepare("SELECT state FROM browser_accounts WHERE provider='apple' AND account_key=?")
              .pluck()
              .get(ADDRESS) as string | undefined;
          } finally {
            db.close();
          }
          calendarRan ||= state === 'needs-update';
          if (!calendarRan) return 'waiting for the Calendar run';
          if (state !== 'connected')
            await page.evaluate((account) => window.brief.checkBrowserAccount('apple-mail', account), id);
          return state;
        },
        { timeout: CHECK_MS, intervals: [5_000] },
      )
      .toBe('connected');

    // 3. Compose: a new message saved to iCloud Mail, then sent past Undo and confirmed from Sent Messages.
    const subject = 'Offsite logistics';
    await go(page, `/inbox/compose?source=apple-mail&account=${encodeURIComponent(id)}`);
    const fresh = composer(page, 'New message');
    await expect(fresh).toBeVisible({ timeout: 30_000 });
    await addRecipient(fresh, 'To', 'dee@example.com');
    await fresh.getByLabel('Subject', { exact: true }).fill(subject);
    const editor = fresh.getByRole('textbox', { name: 'editable markdown' });
    await editor.click();
    await page.keyboard.insertText('Are we still on for the offsite?');
    await expect(status(fresh)).toHaveText('Saved to Apple Mail', { timeout: CHECK_MS });
    expect(await mail()).toContain('savedraft');
    await fresh.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(fresh.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    await expect(fresh).toHaveCount(0, { timeout: CHECK_MS });
    expect((await mail()).filter((call) => call === 'draft/send')).toHaveLength(1);
    await expect
      .poll(async () =>
        (await running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.messages('Sent Messages'))).map(
          (m) => m.subject,
        ),
      )
      .toContain(subject);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.icloud.mail.unseen())).toBe(unreadBefore);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
