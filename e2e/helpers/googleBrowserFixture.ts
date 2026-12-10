/**
 * Google through the browser session in fixture mode (add-browser-session-sources task 17.1). `BRIEF_GMAIL_FIXTURE=1`
 * starts the test Chromium, the fixture sign-in page and the fixture Gmail, Calendar, Contacts and Drive web apps on
 * loopback hosts. A Google sign-in connects the 4 Google sources (D13).
 *
 * The visible sign-in window has no DevTools endpoint, so the spec plays the user through
 * `globalThis.__briefBrowserFixture` in main: it completes the sign-in, then it closes the window.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { signInInWindow } from './browserSessionWindow';

/** The address of the fixture's default mailbox: 4 messages. Any other address gets the second mailbox: 2 messages. */
export const GOOGLE_FIXTURE_EMAIL = 'fixture-user@gmail.com';

interface GoogleFixtureControl {
  complete(provider: string, who: { email: string; name?: string }): void;
}

type FixtureApp = Pick<ElectronApplication, 'evaluate'>;

/** The fixture user completes the Google sign-in in the visible window as `email`. */
const completeSignIn = (app: FixtureApp, email: string) =>
  app.evaluate(
    (_electron, address) =>
      (globalThis as unknown as { __briefBrowserFixture: GoogleFixtureControl }).__briefBrowserFixture.complete(
        'google',
        { email: address, name: 'Fixture User' },
      ),
    email,
  );

/**
 * Add Google account as `email`: Connect opens the visible sign-in window, the user signs in and closes it. Returns
 * after Connect returns. `beforeSignIn` runs while the window is open, before the sign-in completes: the fixture
 * control exists then, and the first import has not started (a spec adds fixture mail there).
 */
export async function connectGoogleFixture(
  app: FixtureApp,
  page: Page,
  profileDir: string,
  email: string = GOOGLE_FIXTURE_EMAIL,
  options: { backfillDays?: number; beforeSignIn?: () => Promise<unknown> } = {},
): Promise<void> {
  const { beforeSignIn, ...connect } = options;
  const connected = page.evaluate((o) => window.brief.connectConnector('gmail', o), connect);
  // Brief starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  await signInInWindow(realpathSync(profileDir), async () => {
    await beforeSignIn?.();
    await completeSignIn(app, email);
  });
  await connected;
}

/** The Gmail account's state, as Settings lists it. */
const gmailState = (page: Page, email: string) =>
  page.evaluate(
    async (key) =>
      (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.find((a) => a.key === key)
        ?.state,
    email,
  );

/**
 * After an app restart: a new start has no signed-in fixture session, so the account goes to `sign-in-needed`. The
 * user then uses Reconnect for that account: the visible window opens, the user signs in and closes it, and the account
 * is connected again.
 */
export async function reconnectGoogleFixture(
  app: FixtureApp,
  page: Page,
  profileDir: string,
  email: string = GOOGLE_FIXTURE_EMAIL,
): Promise<void> {
  await expect.poll(() => gmailState(page, email), { timeout: 60_000 }).toBe('sign-in-needed');
  const connected = page.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), email);
  await signInInWindow(realpathSync(profileDir), () => completeSignIn(app, email));
  await connected;
  await expect.poll(() => gmailState(page, email), { timeout: 60_000 }).toMatch(/^(connected|importing)$/);
}
