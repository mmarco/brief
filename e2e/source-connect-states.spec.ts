/**
 * The states of the connect block (clarify-source-connection-settings 7.1, D1 to D3) on the fixture sign-in pages, for
 * Google and WhatsApp. Connect takes over Brief while Chrome opens. The user closes the window with no
 * sign-in: the block says why nothing connected and offers "Try again". Try again, a sign-in and a closed window then
 * show the account as connected. A Google reconnect also shows the launch on the selected account.
 * Owned temporary profile; the dev bundle is not involved.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeSignInWindow, signInInWindow, waitForSignInWindow } from './helpers/browserSessionWindow';
import { GOOGLE_FIXTURE_EMAIL } from './helpers/googleBrowserFixture';
import { openSettings } from './helpers/settings';
import { ACCOUNT_KEY as WHATSAPP_KEY, NUMBER } from './helpers/whatsappSending';

interface Case {
  name: string;
  env: Record<string, string>;
  section: 'google' | 'whatsapp';
  provider: 'google' | 'whatsapp';
  /** The test id of Connect and Try again. */
  connect: string;
  connectLabel: string;
  openLine: string;
  closedLine: string;
  /** The fixture user's sign-in in the visible window. */
  who: Record<string, string>;
  /** The test id of the account block that the sign-in adds, and its status line. */
  account: string;
  connectedLine: string;
}

const CASES: Case[] = [
  {
    name: 'Google',
    env: { BRIEF_GMAIL_FIXTURE: '1' },
    section: 'google',
    provider: 'google',
    connect: 'add-google-account',
    connectLabel: 'Connect',
    openLine: 'Sign in to Google in Chrome. Then close the Chrome window to return to Brief.',
    closedLine: 'Not connected. No Google account was signed in when the window closed.',
    who: { email: GOOGLE_FIXTURE_EMAIL, name: 'Fixture User' },
    account: `google-account-${GOOGLE_FIXTURE_EMAIL}`,
    connectedLine: 'Connected',
  },
  {
    name: 'WhatsApp',
    env: { BRIEF_WHATSAPP_FIXTURE: '1' },
    section: 'whatsapp',
    provider: 'whatsapp',
    connect: 'add-whatsapp-account',
    connectLabel: 'Link',
    openLine:
      'Scan the QR code in Chrome with WhatsApp on your phone. Then close the Chrome window to return to Brief.',
    closedLine: 'Not linked. No number was linked when the window closed.',
    who: { number: NUMBER },
    account: `account-whatsapp-${WHATSAPP_KEY}`,
    connectedLine: 'Linked',
  },
];

const OPENING = 'Browser is loading…';
const OPEN = 'Finish signing in';
const HEADING = '[data-testid="browser-sign-in-heading"]';

/** Records changes to the selected status text, including phases too brief for polling. */
async function recordStateLines(page: Page, selector: string): Promise<void> {
  await page.evaluate((target) => {
    const w = window as unknown as { __connectLines: string[]; __connectObserver?: MutationObserver };
    w.__connectLines = [];
    w.__connectObserver?.disconnect();
    const read = (): void => {
      const text = document.querySelector(target)?.textContent;
      if (text && w.__connectLines[w.__connectLines.length - 1] !== text) w.__connectLines.push(text);
    };
    read();
    w.__connectObserver = new MutationObserver(read);
    w.__connectObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  }, selector);
}

const stateLines = (page: Page) =>
  page.evaluate(() => (window as unknown as { __connectLines: string[] }).__connectLines);

for (const c of CASES) {
  test(`${c.name}: Connect opens, a window closed with no sign-in says why, and Try again connects`, async () => {
    test.setTimeout(240_000);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), `brief-connect-states-${c.provider}-`)));
    const profileDir = join(dir, 'profile');
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        args: ['.', `--user-data-dir=${profileDir}`],
        timeout: 30_000,
        env: { ...process.env, ...c.env },
      });
      const running = app;
      const page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await page.setViewportSize({ width: 1280, height: 860 });
      await openSettings(page, c.section, { readyAction: c.connect });

      const block = page.getByTestId(`connect-block-${c.provider}`);
      const state = block.getByTestId('connect-block-state');
      const takeover = page.getByTestId('browser-sign-in-takeover');
      const cancel = takeover.getByRole('button', { name: 'Cancel' });
      const heading = takeover.getByRole('heading');
      const connect = page.getByTestId(c.connect);
      const finishSignIn = () =>
        signInInWindow(profileDir, () =>
          running.evaluate(
            (_electron, o) =>
              (
                globalThis.__briefBrowserFixture as unknown as {
                  complete(provider: string, who: Record<string, string>): void;
                }
              ).complete(o.provider, o.who),
            { provider: c.provider, who: c.who },
          ),
        );
      await expect(page.getByTestId(c.connect)).toHaveText(c.connectLabel);
      await expect(page.locator(`[data-testid="${c.account}"]`)).toHaveCount(0);

      // Connect: the opening state, then the open state with Cancel.
      await recordStateLines(page, HEADING);
      const route = new URL(page.url()).hash;
      await connect.click();
      await expect(heading).toHaveText(OPEN, { timeout: 60_000 });
      await expect(takeover).toContainText(c.openLine);
      await expect(takeover.getByRole('button')).toHaveCount(1);
      await expect(page.locator('.brief-sign-in-shell')).toHaveAttribute('inert', '');
      await page.keyboard.press('Alt+ArrowLeft');
      await page.keyboard.press('Escape');
      expect(new URL(page.url()).hash).toBe(route);
      await page.keyboard.press('Tab');
      await expect(cancel).toBeFocused();
      const seen = await stateLines(page);
      expect(seen).toContain(OPENING);
      expect(seen.indexOf(OPENING)).toBeLessThan(seen.indexOf(OPEN));

      // The user closes the window with no sign-in: the reason and Try again.
      await waitForSignInWindow(profileDir);
      await closeSignInWindow(profileDir);
      await expect(takeover).toHaveCount(0, { timeout: 60_000 });
      await expect(state).toHaveText(c.closedLine, { timeout: 60_000 });
      await expect(page.getByTestId(c.connect)).toHaveText('Try again');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const focused = document.activeElement;
            return (
              focused?.matches('h1, h2, h3, main, [role="status"]') || focused?.textContent?.trim() === 'Try again'
            );
          }),
        )
        .toBe(true);
      await expect(page.locator(`[data-testid="${c.account}"]`)).toHaveCount(0);

      // Try again, sign in and close the window: the account is connected.
      await recordStateLines(page, HEADING);
      await connect.click();
      await expect(heading).toHaveText(OPEN, { timeout: 60_000 });
      const retried = await stateLines(page);
      expect(retried).toContain(OPENING);
      expect(retried.indexOf(OPENING)).toBeLessThan(retried.indexOf(OPEN));
      await finishSignIn();
      await expect(page.getByTestId(c.account)).toBeVisible({ timeout: 60_000 });
      const accountStatus = page.getByTestId(`${c.account}-status`);
      await expect(accountStatus).toHaveText(c.connectedLine, { timeout: 90_000 });
      await expect(state).not.toHaveText(c.closedLine);

      if (c.provider === 'google') {
        await running.evaluate(() => globalThis.__briefBrowserFixture!.signOut('google'));
        await page.evaluate(
          (accountKey) => window.brief.connectConnector('gmail', { accountKey }),
          GOOGLE_FIXTURE_EMAIL,
        );
        const reconnect = page.getByTestId(`reconnect-google-${GOOGLE_FIXTURE_EMAIL}`);
        await expect(reconnect).toHaveText('Sign in again', { timeout: 60_000 });
        await recordStateLines(page, HEADING);
        await reconnect.click();
        await expect(heading).toHaveText(OPEN, { timeout: 60_000 });
        expect(await stateLines(page)).toContain(OPENING);
        await finishSignIn();
        await expect(accountStatus).toHaveText(c.connectedLine, { timeout: 90_000 });
      }
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
