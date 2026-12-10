/**
 * Outlook Mail through the browser session in fixture mode (add-browser-session-sources task 17.3).
 * `BRIEF_OUTLOOK_MAIL_FIXTURE=1` starts the test Chromium, the fixture sign-in page and the fixture Outlook web app on
 * loopback hosts. A Microsoft account is identified by its address and tenant (microsoft-accounts).
 *
 * The visible sign-in window has no DevTools endpoint, so the spec plays the user through
 * `globalThis.__briefBrowserFixture` in main: it completes the sign-in, then it closes the window.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { MICROSOFT_CONSUMER_TENANT } from '../../src/source/accountKeys';
import { signInInWindow } from './browserSessionWindow';

/** The fixture's personal account: the personal mailbox, 6 messages in the 12-month window. */
export const OUTLOOK_PERSONAL = { email: 'fixture-user@outlook.com', tenant: MICROSOFT_CONSUMER_TENANT } as const;
/** A work account: the small work mailbox, 1 message. */
export const OUTLOOK_WORK = {
  email: 'fixture-work@contoso.example',
  tenant: '11111111-1111-1111-1111-111111111111',
} as const;

export type OutlookFixtureAccount = { email: string; tenant: string };

/** The account key of a fixture account: `<tenant>:<address>`. */
export const outlookKey = (who: OutlookFixtureAccount): string => `${who.tenant}:${who.email}`;

interface FixtureControl {
  complete(provider: string, who: { email: string; tenant?: string; name?: string }): void;
}

/** The user signs in as `who` in the visible window that Brief opened, then closes the window. */
export async function signInMicrosoft(
  app: Pick<ElectronApplication, 'evaluate'>,
  profileDir: string,
  who: OutlookFixtureAccount = OUTLOOK_PERSONAL,
): Promise<void> {
  // Brief starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  await signInInWindow(realpathSync(profileDir), () =>
    app.evaluate(
      (_electron, w) =>
        (globalThis as unknown as { __briefBrowserFixture: FixtureControl }).__briefBrowserFixture.complete(
          'microsoft',
          { ...w, name: 'Fixture User' },
        ),
      who,
    ),
  );
}

/**
 * After a relaunch: the provider's sessions of `accounts` are signed in again at the fixture, with no window. On a real
 * account the session lives in Chrome's profile and survives a relaunch; the fixture holds it in main's memory, which a
 * relaunch empties. The fixture starts with the first run that needs Chrome, before Chrome loads any page, so this
 * waits for it and restores the sessions at once.
 */
export async function restoreMicrosoftSessions(
  app: Pick<ElectronApplication, 'evaluate'>,
  accounts: readonly OutlookFixtureAccount[],
): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const restored = await app.evaluate((_electron, list) => {
      const fixture = (globalThis as unknown as { __briefBrowserFixture?: FixtureControl }).__briefBrowserFixture;
      if (!fixture) return false;
      for (const who of list) fixture.complete('microsoft', { ...who, name: 'Fixture User' });
      return true;
    }, accounts);
    if (restored) return;
    if (Date.now() > deadline) throw new Error('The browser fixture did not start after the relaunch.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Add Microsoft account as `who` through `connectConnector`. Returns after Connect returns. */
export async function connectOutlookFixture(
  app: Pick<ElectronApplication, 'evaluate'>,
  page: Page,
  profileDir: string,
  who: OutlookFixtureAccount = OUTLOOK_PERSONAL,
  options: { backfillDays?: number } = {},
): Promise<void> {
  const connected = page.evaluate((o) => window.brief.connectConnector('outlook-mail', o), options);
  await signInMicrosoft(app, profileDir, who);
  await connected;
}
