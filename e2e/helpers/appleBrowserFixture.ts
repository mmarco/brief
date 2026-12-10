/**
 * The Apple sources through the browser session in fixture mode (add-browser-session-sources task 17.9).
 * `BRIEF_APPLE_MAIL_FIXTURE=1`, `BRIEF_APPLE_NOTES_FIXTURE=1` or `BRIEF_CONTACTS_FIXTURE=1` starts the test Chromium,
 * the fixture sign-in page and the fixture iCloud Mail, Contacts and Notes services on loopback hosts. 1 Apple sign-in
 * connects the 4 Apple sources (D12).
 *
 * The fixture iCloud holds 3 messages (1 unread, 1 with the file `fixture.txt`), 2 cards (Dee Work, Eve Home) and 1
 * note (Fixture note, in the folder Projects). Apple Calendar has no fixture (D10): its first run finds no calendar
 * service, so the Apple Account then reads "Brief needs an update" and the 4 sources stop. Records stay.
 *
 * The visible sign-in window has no DevTools endpoint, so the spec plays the user through
 * `globalThis.__briefBrowserFixture` in main: it completes the sign-in, then it closes the window.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { signInInWindow } from './browserSessionWindow';

/** The fixture Apple Account. */
export const APPLE_FIXTURE_EMAIL = 'fixture-user@icloud.com';

interface AppleFixtureControl {
  complete(provider: string, who: { email: string }): void;
}

/**
 * Connect `source` as the fixture Apple Account: Connect opens the visible sign-in window, the user signs in and closes
 * it. Returns Connect's state.
 */
export async function connectAppleFixture(
  app: Pick<ElectronApplication, 'evaluate'>,
  page: Page,
  profileDir: string,
  source: 'apple-mail' | 'apple-contacts' | 'apple-calendar' | 'apple-notes' = 'apple-mail',
): Promise<{ status: string; error?: string }> {
  const connected = page.evaluate((kind) => window.brief.connectConnector(kind), source);
  // Brief starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  await signInInWindow(realpathSync(profileDir), () =>
    app.evaluate(
      (_electron, email) =>
        (globalThis as unknown as { __briefBrowserFixture: AppleFixtureControl }).__briefBrowserFixture.complete(
          'apple',
          { email },
        ),
      APPLE_FIXTURE_EMAIL,
    ),
  );
  return connected;
}

/**
 * Apple Calendar has no fixture (D10): its first run moves the Apple Account to needs-update, and a writer then refuses
 * the account. This waits for that run, holds the Calendar check back with a block that Check again does not lift, and
 * does the user's Check again on `source` until the Apple Account is connected again.
 */
export async function holdAppleCalendarBack(
  page: Page,
  profileDir: string,
  source: 'apple-mail' | 'apple-contacts' | 'apple-notes' = 'apple-mail',
  timeout = 120_000,
): Promise<void> {
  let calendarRan = false;
  await expect
    .poll(
      async () => {
        const db = new Database(join(profileDir, 'brief.db'));
        let state: string | undefined;
        let accountId: string | undefined;
        try {
          // A block of its own cause: Check again lifts only `needs-update` and `sign-in-needed` blocks and makes those
          // sources due at once. A hold by the due time alone did not survive it, so the Calendar check ran again and
          // moved the account back (the needs-update flake of 2026-12-08).
          db.prepare(
            "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='held-by-test',next_eligible_at=? WHERE account_id IN (SELECT id FROM source_accounts WHERE source='apple-calendar')",
          ).run(Date.now() + 86_400_000);
          state = db
            .prepare("SELECT state FROM browser_accounts WHERE provider='apple' AND account_key=?")
            .pluck()
            .get(APPLE_FIXTURE_EMAIL) as string | undefined;
          accountId = db
            .prepare('SELECT id FROM source_accounts WHERE source=? AND account_key=?')
            .pluck()
            .get(source, APPLE_FIXTURE_EMAIL) as string | undefined;
        } finally {
          db.close();
        }
        calendarRan ||= state === 'needs-update';
        if (!calendarRan) return 'waiting for the Calendar run';
        if (state !== 'connected' && accountId)
          await page.evaluate(({ kind, id }) => window.brief.checkBrowserAccount(kind, id), {
            kind: source,
            id: accountId,
          });
        return state;
      },
      { timeout, intervals: [5_000] },
    )
    .toBe('connected');
}
