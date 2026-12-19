/**
 * The Apple sources through the browser session in fixture mode (add-browser-session-sources task 17.9).
 * `BRIEF_APPLE_MAIL_FIXTURE=1`, `BRIEF_APPLE_NOTES_FIXTURE=1` or `BRIEF_CONTACTS_FIXTURE=1` starts the test Chromium,
 * the fixture sign-in page and the fixture iCloud Mail, Contacts and Notes services on loopback hosts. 1 Apple sign-in
 * connects the 4 Apple sources (D12).
 *
 * The fixture iCloud holds 3 messages (1 unread, 1 with the file `fixture.txt`), 2 cards (Dee Work, Eve Home) and 1
 * note (Fixture note, in the folder Projects). Apple Calendar has no fixture (D10): its first run finds no calendar
 * service. Only the Calendar reader pauses.
 *
 * The visible sign-in window has no DevTools endpoint, so the spec plays the user through
 * `globalThis.__briefBrowserFixture` in main: it completes the sign-in, then it closes the window.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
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

/** The missing Calendar service exercises source isolation before a sibling operation. */
export async function waitForAppleCalendarPause(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.brief.listSourceSyncStatus()).find((row) => row.source === 'apple-calendar')?.errorCode,
        ),
      { timeout: 120_000 },
    )
    .toBe('source-needs-update');
}
