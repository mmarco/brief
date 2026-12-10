/**
 * Mail sources through the fixture pages (add-browser-session-sources tasks 17.1 and 17.10): the fixture Gmail with
 * the removed gog fixture's default six, and Apple Mail through the fixture iCloud.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { APPLE_FIXTURE_EMAIL } from './appleBrowserFixture';
import { signInInWindow } from './browserSessionWindow';
import { connectGoogleFixture } from './googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  defaultSixGmailMessages,
  gmailImportComplete,
  type FixtureGmailMessage,
} from './gmailFixtureMail';

type FixtureApp = Pick<ElectronApplication, 'evaluate'>;

/**
 * Signs in to the fixture Google account over the removed gog fixture's default six; returns when they are held.
 * `messages` replaces the default six with a variant of it (for example `defaultSixWithQ3Files`).
 */
export async function connectGmailDefaultSix(
  app: FixtureApp,
  page: Page,
  profile: string,
  messages: readonly FixtureGmailMessage[] = defaultSixGmailMessages(),
): Promise<void> {
  await connectGoogleFixture(app, page, profile, undefined, {
    beforeSignIn: async () => {
      await clearFixtureMailbox(app);
      await addGmailMessages(app, messages);
    },
  });
  await gmailImportComplete(page);
  await expect
    .poll(() =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count),
    )
    .toBe(messages.length);
}

/** A message that a spec adds to the fixture iCloud Mail (`__briefBrowserFixture.icloud.mail.add`), without file bytes. */
export interface FixtureIcloudMail {
  folder: string;
  subject: string;
  from: string;
  to: string[];
  receivedAt: number;
  text?: string;
  html?: string;
  seen?: boolean;
  flagged?: boolean;
  messageId?: string;
}

/** Adds `mail` to the fixture iCloud Mail of the running app. */
export function addIcloudMail(app: FixtureApp, mail: FixtureIcloudMail): Promise<void> {
  return app.evaluate(
    (_electron, m) =>
      void (
        globalThis as unknown as { __briefBrowserFixture: { icloud: { mail: { add(m: unknown): unknown } } } }
      ).__briefBrowserFixture.icloud.mail.add(m),
    mail,
  );
}

/** "Q3 launch sync" from Anna Lopez <anna@example.com>, as the removed local Apple Mail fixture held it. */
export function annaQ3IcloudMail(nowMs: number, o: { flagged?: boolean } = {}): FixtureIcloudMail {
  return {
    folder: 'INBOX',
    subject: 'Q3 launch sync',
    from: 'Anna Lopez <anna@example.com>',
    to: ['fixture-user@icloud.com'],
    receivedAt: nowMs - 3_600_000,
    text: 'Can we move the Q3 launch sync to Thursday?',
    html: '<p>Can we move the Q3 launch sync to Thursday?</p>',
    messageId: '<fixture-anna-1@example.com>',
    ...(o.flagged ? { flagged: true } : {}),
  };
}

/**
 * Connects Apple Mail as the fixture Apple Account, with `mails` added to the fixture iCloud Mail first (it holds 3
 * messages of its own), and holds the Apple Calendar check back so that the account stays connected (the fixture
 * iCloud has no calendar service, D10). One Apple sign-in also connects Apple Contacts and Apple Notes (D12).
 */
export async function connectAppleMailFixture(
  app: FixtureApp,
  page: Page,
  profile: string,
  mails: readonly FixtureIcloudMail[] = [],
): Promise<void> {
  const connected = page.evaluate(() => window.brief.connectConnector('apple-mail'));
  // The fixture control in main exists once the sign-in window opens; the first walk starts after the sign-in. Brief
  // starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  await signInInWindow(realpathSync(profile), async () => {
    for (const mail of mails) await addIcloudMail(app, mail);
    await app.evaluate(
      (_electron, email) =>
        (
          globalThis as unknown as {
            __briefBrowserFixture: { complete(provider: string, who: { email: string }): void };
          }
        ).__briefBrowserFixture.complete('apple', { email }),
      APPLE_FIXTURE_EMAIL,
    );
  });
  const state = await connected;
  expect(state.status, state.error).toBe('connected');
  // Apple Calendar has no fixture (D10): its run moves the Apple Account to needs-update. Each try holds the Calendar
  // check back and, after such a run, does the user's Check again, until Apple Mail holds the messages. The hold is a
  // block of its own cause: Check again runs the read of the source that stopped the account (D7), and Calendar has no
  // fixture page, so Calendar must not be that source.
  await expect
    .poll(
      async () => {
        const db = new Database(join(profile, 'brief.db'));
        let state: string | undefined;
        let accountId: string | undefined;
        try {
          db.prepare(
            "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='held-by-test',next_eligible_at=? WHERE account_id IN (SELECT id FROM source_accounts WHERE source='apple-calendar')",
          ).run(Date.now() + 86_400_000);
          state = db
            .prepare("SELECT state FROM browser_accounts WHERE provider='apple' AND account_key=?")
            .pluck()
            .get(APPLE_FIXTURE_EMAIL) as string | undefined;
          accountId = db
            .prepare("SELECT id FROM source_accounts WHERE source='apple-mail' AND account_key=?")
            .pluck()
            .get(APPLE_FIXTURE_EMAIL) as string | undefined;
        } finally {
          db.close();
        }
        if (state !== 'connected' && accountId)
          await page.evaluate((id) => window.brief.checkBrowserAccount('apple-mail', id), accountId);
        const count = await page.evaluate(
          async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count ?? 0,
        );
        return state === 'connected' && count >= mails.length + 3;
      },
      { timeout: 180_000, intervals: [5_000] },
    )
    .toBe(true);
}
