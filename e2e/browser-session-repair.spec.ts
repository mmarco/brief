/**
 * Repair sign-ins of 2 Google accounts in 1 visible session (add-browser-session-sources D17, task 6.8), end to end with
 * fixtures: the test Chromium, the fixture sign-in pages and the fixture Google web apps on loopback hosts.
 *
 *   - BRIEF_GMAIL_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *
 * The test plays the user and the provider through `globalThis.__briefBrowserFixture` in main: the provider signs both
 * accounts out, the user completes the sign-in in the first tab only and closes the window (the visible Chrome quits; it
 * has no DevTools endpoint). Spec: browser-session-sources
 * "The user repairs lost sign-ins in one visible browser session", scenarios "Nothing opens unasked", "Partial repair"
 * and "Hidden work resumes after repair".
 */
import { test, expect, chromium, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import {
  closeSignInWindow,
  expectFeaturePages,
  signInInWindow,
  waitForSignInWindow,
} from './helpers/browserSessionWindow';
import { openSettings } from './helpers/settings';
import { openInboxSources } from './helpers/inbox';
import { devToolsEndpointFromPortFile } from '../src/shared/node/browser-session/attach';
import { visibleChromePid } from '../src/main/browser-session/testing/fakes';
import { systemProfileLockSystem } from '../src/main/browser-session/orphan';

const FIRST = 'fixture-user@gmail.com';
const SECOND = 'me@work.example';

interface FixtureControl {
  complete(provider: string, who: { email: string; name?: string }, o?: { tab?: string }): void;
  signOut(provider: string, email?: string): void;
  signInPagesServed(provider: string): number;
  addGmailMessage(email: string, o: { id: string; subject: string }): void;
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

const gmailRows = (page: Page) =>
  page.evaluate(async () =>
    ((await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts ?? []).map((a) => ({
      key: a.key,
      state: a.state,
      count: a.count,
      message: a.message ?? null,
    })),
  );
const gmailOf = async (page: Page, key: string) => (await gmailRows(page)).find((row) => row.key === key);

/** The pages of the Brief-owned Chrome, by address. */
async function chromePages(profileDir: string): Promise<string[]> {
  const endpoint = devToolsEndpointFromPortFile(
    readFileSync(join(profileDir, 'browser-profile', 'DevToolsActivePort'), 'utf8'),
  );
  if (!endpoint) throw new Error('the Brief-owned Chrome has no DevTools endpoint');
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    return browser.contexts().flatMap((context) => context.pages().map((tab) => tab.url()));
  } finally {
    await browser.close();
  }
}

/** True while the Brief-owned Chrome runs hidden: no visible Chrome runs, and the hidden one has its endpoint. */
async function chromeHidden(profileDir: string): Promise<boolean> {
  if (visibleChromePid(profileDir) !== null) return false;
  const endpoint = devToolsEndpointFromPortFile(
    readFileSync(join(profileDir, 'browser-profile', 'DevToolsActivePort'), 'utf8'),
  );
  if (!endpoint) return false;
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    const cdp = await browser.newBrowserCDPSession();
    const { userAgent } = (await cdp.send('Browser.getVersion')) as { userAgent: string };
    return userAgent.includes('HeadlessChrome');
  } finally {
    await browser.close();
  }
}

/** The command line of the visible Chrome: its tab addresses are on it. */
function visibleCommandLine(profileDir: string): string {
  const pid = visibleChromePid(profileDir);
  if (pid === null) throw new Error('no visible Chrome runs');
  const command = systemProfileLockSystem().commandLine(pid);
  if (command === null) throw new Error('cannot read the visible Chrome command line');
  return command;
}

/**
 * Add Google account as `email`. The user signs in in the visible window after it opened, then
 * closes the window: the visible Chrome has no DevTools endpoint.
 */
async function addAccount(app: ElectronApplication, page: Page, email: string, profileDir: string): Promise<void> {
  const complete = () =>
    app.evaluate(
      (_electron, address) => globalThis.__briefBrowserFixture!.complete('google', { email: address }),
      email,
    );
  // The user signs in in the visible window, then closes it.
  await Promise.all([
    page.evaluate(() => window.brief.connectConnector('gmail')),
    signInInWindow(profileDir, complete),
  ]);
}

test('2 Google accounts need sign-in; the user repairs 1 in 1 visible session and leaves the other', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;

    // Connect 2 accounts; each imports.
    await addAccount(running, page, FIRST, profile.profileDir);
    await addAccount(running, page, SECOND, profile.profileDir);
    await expect
      .poll(async () => Object.fromEntries((await gmailRows(page)).map((row) => [row.key, row.count])), {
        timeout: 120_000,
      })
      .toEqual({ [FIRST]: 4, [SECOND]: 2 });
    await expect
      .poll(async () => (await gmailRows(page)).map((row) => row.state), { timeout: 60_000 })
      .toEqual(['connected', 'connected']);

    // The provider signs both accounts out. The next checks find the lost session: both accounts show
    // "Sign-in needed" and no window opens.
    await running.evaluate(() => globalThis.__briefBrowserFixture!.signOut('google'));
    for (const key of [FIRST, SECOND])
      await page.evaluate((accountKey) => window.brief.connectConnector('gmail', { accountKey }), key);
    await expect
      .poll(async () => (await gmailRows(page)).map((row) => row.state), { timeout: 60_000 })
      .toEqual(['sign-in-needed', 'sign-in-needed']);
    // No window opened: the Brief-owned Chrome still runs hidden.
    expect(await chromeHidden(profile.profileDir)).toBe(true);
    expect(await page.evaluate(() => window.brief.browserRepairCandidates())).toMatchObject({ count: 2 });

    // Settings keeps individual sign-in actions. Inbox Sources offers group repair.
    await openSettings(page, 'google');
    for (const key of [FIRST, SECOND])
      await expect(page.getByTestId(`reconnect-google-${key}`)).toHaveText('Sign in again');
    await expect(page.getByTestId('settings-page').getByTestId('repair-sign-ins')).toHaveCount(0);
    await page.evaluate(() => {
      location.hash = '/inbox';
    });
    const sources = await openInboxSources(page);
    const startRepair = sources.getByTestId('repair-sign-ins-start');
    await expect(startRepair).toHaveText('Repair sign-ins (2)');
    const takeover = page.getByTestId('browser-sign-in-takeover');
    const start = async () => {
      await startRepair.click();
      await sources.getByRole('button', { name: 'Continue' }).click();
      await expect(takeover.getByRole('heading')).toHaveText('Finish signing in', { timeout: 60_000 });
      await expect(takeover).toContainText('Sign in to the accounts you want to repair in Chrome.');
    };
    await start();
    await takeover.getByRole('button', { name: 'Cancel' }).click();
    await expect(takeover).toHaveCount(0, { timeout: 60_000 });
    await expect(startRepair).toHaveText('Repair sign-ins (2)');

    // Repair opens 1 window with 2 tabs, 1 for each account, and no DevTools endpoint.
    await start();
    await waitForSignInWindow(profile.profileDir);
    expect(await chromeHidden(profile.profileDir)).toBe(false);
    const commandLine = visibleCommandLine(profile.profileDir);
    expect(commandLine).not.toContain('--remote-debugging');
    expect(commandLine.match(/http:\/\/signin\.[^\s]+/g)).toHaveLength(2);

    // A new message reaches the first account while it waits.
    await running.evaluate(
      (_electron, email) =>
        globalThis.__briefBrowserFixture!.addGmailMessage(email, {
          id: '18f0000000000001',
          subject: 'While signed out',
        }),
      FIRST,
    );

    // The user completes the first tab only, then closes the window.
    await running.evaluate(
      (_electron, email) => globalThis.__briefBrowserFixture!.complete('google', { email }, { tab: email }),
      FIRST,
    );
    // The window does not close by itself, and nothing is bound while it is open.
    expect((await gmailOf(page, FIRST))?.state).toBe('sign-in-needed');
    await closeSignInWindow(profile.profileDir);
    await expect(takeover).toHaveCount(0, { timeout: 60_000 });
    await expect(sources.getByTestId('repair-progress').locator('li')).toHaveCount(2);

    // The first account is connected and imports from its checkpoint, with no duplicate record.
    await expect.poll(async () => (await gmailOf(page, FIRST))?.count, { timeout: 60_000 }).toBe(5);
    await expect.poll(async () => (await gmailOf(page, FIRST))?.state, { timeout: 60_000 }).toBe('connected');
    // The second account stays "Sign-in needed" with Sign in again, and no error shows.
    await expectFeaturePages(profile.profileDir, 7);
    expect(await gmailOf(page, SECOND)).toEqual({ key: SECOND, state: 'sign-in-needed', count: 2, message: null });
    const gmailError = await page.evaluate(
      async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.error ?? null,
    );
    expect(gmailError).toBeNull();
    await openSettings(page, 'google');
    await expect(page.getByTestId(`reconnect-google-${SECOND}`)).toHaveText('Sign in again');
    await expect(page.getByTestId('settings-page').getByTestId('repair-sign-ins')).toHaveCount(0);
    await page.evaluate(() => {
      location.hash = '/inbox';
    });
    await expect((await openInboxSources(page)).getByTestId('repair-sign-ins-start')).toHaveText('Repair sign-ins (1)');
    // After the close, Chrome runs hidden again and no page of the repair is open.
    expect(await chromeHidden(profile.profileDir)).toBe(true);
    expect((await chromePages(profile.profileDir)).filter((url) => url.includes('signin.'))).toEqual([]);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
