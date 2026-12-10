/**
 * Gmail through the browser session (add-browser-session-sources task 4.6), end to end with fixtures: the test
 * Chromium, the fixture sign-in page and the fixture Gmail web app on loopback hosts. No Google and no gog.
 *
 *   - BRIEF_GMAIL_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *
 * The test plays the user through `globalThis.__briefBrowserFixture` in main: it completes the sign-in, and it
 * closes the visible window (the visible Chrome quits). The visible Chrome has no DevTools endpoint. Brief types
 * nothing.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { closeSignInWindow, signInInWindow, waitForSignInWindow } from './helpers/browserSessionWindow';
import { isGmailReadCall } from '../src/connectors/gmail/browser/client';

const EMAIL = 'fixture-user@gmail.com';
const UNREAD_ID = '18c0000000000001';

interface FixtureControl {
  complete(provider: string, who: { email: string; name?: string }): void;
  signInPagesServed(provider: string): number;
  typed(): number;
  requests(): Array<{ provider: string | null; app: string | null; method: string; path: string }>;
  origins(provider: string): { signIn: string; app: Record<string, string> };
  gmail: { labels(id: string): string[]; stateChanges(): number };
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
      BRIEF_GMAIL_FIXTURE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

const gmailAccounts = (page: Page) =>
  page.evaluate(async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts ?? []);
const gmailCount = (page: Page) =>
  page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count ?? 0);

test('Gmail signs in through the browser session and imports read-only', async () => {
  test.setTimeout(180_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;

    // Closing the window before sign-in completes adds no account.
    const abandoned = page.evaluate(() => window.brief.connectConnector('gmail'));
    await waitForSignInWindow(profile.profileDir);
    await closeSignInWindow(profile.profileDir);
    await abandoned;
    expect(await gmailAccounts(page)).toEqual([]);

    // Connect opens the fixture sign-in page; the user completes it and closes the window; the account is connected
    // and imports.
    const connected = page.evaluate(() => window.brief.connectConnector('gmail'));
    await signInInWindow(profile.profileDir, () =>
      // ElectronApplication.evaluate hands the function the electron module first, then the argument.
      running.evaluate(
        (_electron, email) => globalThis.__briefBrowserFixture!.complete('google', { email, name: 'Fixture User' }),
        EMAIL,
      ),
    );
    await connected;
    await expect.poll(() => gmailCount(page), { timeout: 60_000 }).toBe(4);
    await expect
      .poll(async () => (await gmailAccounts(page)).map((a) => ({ key: a.key, state: a.state })), { timeout: 60_000 })
      .toEqual([{ key: EMAIL, state: 'connected' }]);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.typed())).toBe(0);

    // Unread mail stays unread, and nothing changed state at the fixture provider.
    expect(
      await running.evaluate((_electron, id) => globalThis.__briefBrowserFixture!.gmail.labels(id), UNREAD_ID),
    ).toContain('UNREAD');
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.gmail.stateChanges())).toBe(0);

    // The fixture Gmail app saw only GMAIL_READ_CALLS, and every request went to a fixture host on loopback.
    const requests = await running.evaluate(() => globalThis.__briefBrowserFixture!.requests());
    const mail = requests.filter((r) => r.provider === 'google' && r.app === 'mail');
    expect(mail.length).toBeGreaterThan(0);
    for (const request of mail) expect(isGmailReadCall(request.method, request.path), request.path).toBe(true);
    for (const request of requests) expect(request.provider).toBe('google');
    const origins = await running.evaluate(() => globalThis.__briefBrowserFixture!.origins('google'));
    for (const origin of [origins.signIn, ...Object.values(origins.app)])
      expect(origin).toMatch(/^http:\/\/[a-z]+\.google\.localhost:\d+$/);

    await openSettings(page, 'google');
    // A connected account offers no Sign in again (its row can show the import's progress in place of its state).
    await expect(page.getByTestId(`google-account-${EMAIL}`)).toContainText('Gmail');
    await expect(page.getByTestId(`reconnect-google-${EMAIL}`)).toHaveCount(0);

    // A signed-out provider: the next start's import finds Gmail's signed-out state. The account shows
    // "Sign-in needed" with Sign in again, and the held mail stays.
    await app.close();
    app = undefined;
    ({ app, page } = await launch(profile.profileDir));
    await expect
      .poll(async () => (await gmailAccounts(page)).map((a) => a.state), { timeout: 60_000 })
      .toEqual(['sign-in-needed']);
    expect(await gmailCount(page)).toBe(4);
    await openSettings(page, 'google');
    await expect(page.getByTestId(`google-account-${EMAIL}`)).toContainText('Sign-in needed');
    await expect(page.getByTestId(`reconnect-google-${EMAIL}`)).toHaveText('Sign in again');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
