/**
 * The states of the connect block (clarify-source-connection-settings 7.1, D1 to D3) on the fixture sign-in pages, for
 * Google and for WhatsApp. Connect shows the opening state, then the open state. The user closes the window with no
 * sign-in: the block says why nothing connected and offers "Try again". Try again, a sign-in and a closed window then
 * show the account as connected. The phase comes from main, so the spec records each state line that the block shows.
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
  /** The test id of Connect and Try again, and of Cancel. */
  connect: string;
  cancel: string;
  connectLabel: string;
  openLine: string;
  closedLine: string;
  /** The fixture user's sign-in in the visible window. */
  who: Record<string, string>;
  /** The test id of the account block that the sign-in adds, and its status line. */
  account: string;
  connectedLine: RegExp;
}

const CASES: Case[] = [
  {
    name: 'Google',
    env: { BRIEF_GMAIL_FIXTURE: '1' },
    section: 'google',
    provider: 'google',
    connect: 'add-google-account',
    cancel: 'cancel-gmail',
    connectLabel: 'Connect',
    openLine: 'Sign in to Google in Chrome, then close the window.',
    closedLine: 'Not connected. No Google account was signed in when the window closed.',
    who: { email: GOOGLE_FIXTURE_EMAIL, name: 'Fixture User' },
    account: `google-account-${GOOGLE_FIXTURE_EMAIL}`,
    connectedLine: /^Connected\./,
  },
  {
    name: 'WhatsApp',
    env: { BRIEF_WHATSAPP_FIXTURE: '1' },
    section: 'whatsapp',
    provider: 'whatsapp',
    connect: 'add-whatsapp-account',
    cancel: 'cancel-whatsapp',
    connectLabel: 'Link',
    openLine: 'Scan the code in Chrome with WhatsApp on your phone, then close the window.',
    closedLine: 'Not linked. No number was linked when the window closed.',
    who: { number: NUMBER },
    account: `account-whatsapp-${WHATSAPP_KEY}`,
    connectedLine: /^Linked\./,
  },
];

const OPENING_LINE = 'Opening Chrome. Imports pause until the window closes.';

/** Records each text of the block's state line, from now on, in `window.__connectLines`. */
async function recordStateLines(page: Page, provider: string): Promise<void> {
  await page.evaluate((id) => {
    const w = window as unknown as { __connectLines: string[]; __connectObserver?: MutationObserver };
    w.__connectLines = [];
    w.__connectObserver?.disconnect();
    const read = (): void => {
      const text = document.querySelector(
        `[data-testid="connect-block-${id}"] [data-testid="connect-block-state"]`,
      )?.textContent;
      if (text && w.__connectLines[w.__connectLines.length - 1] !== text) w.__connectLines.push(text);
    };
    read();
    w.__connectObserver = new MutationObserver(read);
    w.__connectObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  }, provider);
}

const stateLines = (page: Page) =>
  page.evaluate(() => (window as unknown as { __connectLines: string[] }).__connectLines);

for (const c of CASES) {
  test(`${c.name}: Connect opens, a window closed with no sign-in says why, and Try again connects`, async () => {
    test.setTimeout(180_000);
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
      await expect(page.getByTestId(c.connect)).toHaveText(c.connectLabel);
      await expect(page.locator(`[data-testid="${c.account}"]`)).toHaveCount(0);

      // Connect: the opening state, then the open state with Cancel.
      await recordStateLines(page, c.provider);
      await page.getByTestId(c.connect).click();
      await expect(state).toHaveText(c.openLine, { timeout: 60_000 });
      await expect(page.getByTestId(c.cancel)).toHaveText('Cancel');
      const seen = await stateLines(page);
      expect(seen).toContain(OPENING_LINE);
      expect(seen.indexOf(OPENING_LINE)).toBeLessThan(seen.indexOf(c.openLine));

      // The user closes the window with no sign-in: the reason and Try again.
      await waitForSignInWindow(profileDir);
      await closeSignInWindow(profileDir);
      await expect(state).toHaveText(c.closedLine, { timeout: 60_000 });
      await expect(page.getByTestId(c.connect)).toHaveText('Try again');
      await expect(page.locator(`[data-testid="${c.account}"]`)).toHaveCount(0);

      // Try again, sign in and close the window: the account is connected.
      await page.getByTestId(c.connect).click();
      await expect(state).toHaveText(c.openLine, { timeout: 60_000 });
      await signInInWindow(profileDir, () =>
        running.evaluate(
          (_electron, o) =>
            (
              globalThis as unknown as {
                __briefBrowserFixture: { complete(provider: string, who: Record<string, string>): void };
              }
            ).__briefBrowserFixture.complete(o.provider, o.who),
          { provider: c.provider, who: c.who },
        ),
      );
      await expect(page.getByTestId(c.account)).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId(`${c.account}-status`)).toHaveText(c.connectedLine, { timeout: 90_000 });
      await expect(state).not.toHaveText(c.closedLine);
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
