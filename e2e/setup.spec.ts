/**
 * First-run Setup on isolated fixture profiles (self-contained-mac-install 6.3, first-run-setup spec): an empty
 * profile opens Setup; Gmail, Apple Notes, Messages and Obsidian are checked, given 6 months and walked through
 * Settings' own connects in the order Google, Apple Account, Messages, Obsidian; a relaunch after the first connect
 * resumes at the second; Finish records the choice so the next launch opens as usual, and Gmail's config holds the 6
 * months. Google and the Apple Account sign in through the fixture pages of the browser session
 * (add-browser-session-sources task 17.10); only Messages asks for Full Disk Access. A browser-session Setup
 * (add-browser-session-sources 12.2) asks for no macOS access, shows the connect block before the window opens, and
 * shows Try again after a window closed early (clarify-source-connection-settings D3). A profile with a retained account never opens Setup.
 * Every launch is stock Electron with BRIEF_SETUP_FIXTURE=off: playwright.config.ts otherwise reads an empty profile
 * as Setup skipped.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { closeSignInWindow, signInInWindow, waitForSignInWindow } from './helpers/browserSessionWindow';
import { APPLE_FIXTURE_EMAIL } from './helpers/appleBrowserFixture';

const SEED = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');
const GOOGLE_EMAIL = 'fixture-user@gmail.com';

test.skip(process.platform !== 'darwin', 'Setup is macOS only');

async function open(profileDir: string, env: Record<string, string>) {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: { ...process.env, BRIEF_SETUP_FIXTURE: 'off', ...env },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}
const hashOf = (page: Page): string => new URL(page.url()).hash;
const status = (page: Page, key: string) => page.getByTestId(`setup-walk-${key}-status`);

/** The user signs in as the fixture account of `provider` in the visible window, then closes it. */
const signIn = (app: ElectronApplication, profileDir: string, provider: 'google' | 'apple', email: string) =>
  signInInWindow(profileDir, () =>
    app.evaluate((_electron, who) => globalThis.__briefBrowserFixture!.complete(who.provider, { email: who.email }), {
      provider,
      email,
    }),
  );

test('an empty profile opens Setup, walks Google, the Apple Account, Messages and Obsidian with 6 months, resumes after a relaunch, and Finish opens as usual', async () => {
  test.setTimeout(300_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-setup-e2e-')));
  const profileDir = join(dir, 'profile');
  const vault = join(dir, 'Fixture Vault');
  cpSync(SEED, vault, { recursive: true });
  // An empty file opens as an empty SQLite database: the Full Disk Access probe of Messages reports access.
  const chatDb = join(dir, 'chat.db');
  writeFileSync(chatDb, '');
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_APPLE_NOTES_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    BRIEF_CHATDB_PATH: chatDb,
    BRIEF_OBSIDIAN_FIXTURE: vault,
  };
  const checked = ['gmail', 'apple-notes', 'imessage', 'obsidian'];
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await open(profileDir, env));
    await expect(page.getByTestId('setup-page')).toBeVisible();
    expect(hashOf(page)).toBe('#/setup');
    expect(await page.evaluate(() => window.brief.getSetup())).toBeNull();

    // ── Checklist and import window: intent only ────────────────────────────
    for (const source of checked) {
      const box = page.getByTestId(`setup-check-${source}`);
      await expect(box).toBeEnabled({ timeout: 30_000 });
      await box.check();
      await expect(box).toBeChecked();
    }
    expect(
      (await page.evaluate(() => window.brief.listConnectorStatus())).filter((s) => s.status === 'connected'),
    ).toEqual([]);
    await page.getByTestId('setup-continue').click();
    await page.getByTestId('setup-window-180').click();
    await expect(page.getByTestId('setup-window-180')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('setup-continue').click();
    // Only Messages reads this Mac: its Full Disk Access step probes the fixture chat.db, which opens.
    await expect(page.getByTestId('setup-page')).toHaveAttribute('data-step', 'access');
    await expect(page.getByTestId('setup-access-status')).toHaveText('Granted');
    await page.getByTestId('setup-continue').click();

    // ── The walk: Google first (task 12.1), then relaunch ──────────────────
    await expect(page.getByTestId('setup-walk-google')).toHaveAttribute('data-outcome', 'current');
    await expect(page.getByTestId('connect-block-google')).toBeVisible();
    await expect(page.getByTestId('setup-connect-google')).toHaveText('Connect');
    await page.getByTestId('setup-connect-google').click();
    await signIn(app, profileDir, 'google', GOOGLE_EMAIL);
    await expect(status(page, 'google')).toHaveText('Connected', { timeout: 60_000 });
    await expect(page.getByTestId('setup-walk-apple')).toHaveAttribute('data-outcome', 'current');
    await app.close();
    app = undefined;

    ({ app, page } = await open(profileDir, env));
    await expect(page.getByTestId('setup-page')).toHaveAttribute('data-step', 'connect');
    await expect(status(page, 'google')).toHaveText('Connected', { timeout: 30_000 });
    // 1 Apple Account step connects the checked Apple sources through the fixture iCloud (D12).
    await expect(page.getByTestId('setup-walk-apple')).toHaveAttribute('data-outcome', 'current');
    await expect(page.getByTestId('setup-connect-apple')).toHaveText('Connect');
    await page.getByTestId('setup-connect-apple').click();
    await signIn(app, profileDir, 'apple', APPLE_FIXTURE_EMAIL);
    await expect(status(page, 'apple')).toHaveText('Connected', { timeout: 60_000 });
    await expect(page.getByTestId('setup-walk-imessage')).toHaveAttribute('data-outcome', 'current');
    await page.getByTestId('setup-connect-imessage').click();
    await expect(status(page, 'imessage')).toHaveText('Connected', { timeout: 60_000 });
    await expect(page.getByTestId('setup-walk-obsidian')).toHaveAttribute('data-outcome', 'current');
    await page.getByTestId('setup-connect-obsidian').click();
    await expect(status(page, 'obsidian')).toHaveText('Connected', { timeout: 60_000 });

    // ── Ask and Search, then Finish ─────────────────────────────────────────
    await page.getByTestId('setup-continue').click();
    await expect(page.getByTestId('setup-page')).toHaveAttribute('data-step', 'ask');
    await page.getByTestId('setup-continue').click();
    await expect(page.getByTestId('setup-page')).toHaveAttribute('data-step', 'search');
    await page.getByTestId('setup-finish').click();
    await expect.poll(() => hashOf(page)).toBe('#/inbox');
    expect(await page.evaluate(() => window.brief.getSetup())).toMatchObject({
      status: 'finished',
      checked,
      importWindow: 180,
    });
    expect(JSON.parse(readFileSync(join(profileDir, 'connector-state', 'gmail-config.json'), 'utf8'))).toMatchObject({
      backfillDays: 180,
    });
    await app.close();
    app = undefined;

    ({ app, page } = await open(profileDir, env));
    await expect.poll(() => hashOf(page)).toBe('#/inbox');
    await expect(page.getByTestId('setup-page')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Fixture-mode control that main installs (add-browser-session-sources D10): the test plays the user in the window. */
interface FixtureControl {
  complete(provider: string, who: { email: string; name?: string }): void;
  typed(): number;
}
declare global {
  // eslint-disable-next-line no-var -- the dev-only fixture control that main installs in fixture mode
  var __briefBrowserFixture: FixtureControl | undefined;
}

// Browser-session Setup (add-browser-session-sources 12.1, 12.2). Stock Electron with the test Chromium and the
// fixture sign-in pages: no Google, no Apple and no macOS access. Gmail and the 4 Apple sources use the browser path.
test('a browser-session Setup asks for no macOS access, shows the connect block first, and a closed window shows Try again', async () => {
  test.setTimeout(240_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile.profileDir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_SETUP_FIXTURE: 'off',
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_APPLE_MAIL_FIXTURE: '1',
        BRIEF_APPLE_NOTES_FIXTURE: '1',
      },
    });
    const running = app;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect(page.getByTestId('setup-page')).toBeVisible();

    for (const source of ['gmail', 'apple-mail', 'apple-notes']) {
      const box = page.getByTestId(`setup-check-${source}`);
      await expect(box).toBeEnabled({ timeout: 30_000 });
      await box.check();
    }
    await expect(page.getByTestId('setup-source-apple-mail')).toContainText('Apple Account sign-in in Chrome');
    await page.getByTestId('setup-continue').click();
    await page.getByTestId('setup-window-180').click();
    await page.getByTestId('setup-continue').click();
    // iCloud needs no macOS access: the walk follows the import window.
    await expect(page.getByTestId('setup-page')).toHaveAttribute('data-step', 'connect');
    await expect(page.getByLabel('Setup steps')).not.toContainText('macOS access');

    // Google first: the connect block, with the Drive disclosure, shows before any window opens.
    const google = page.getByTestId('setup-walk-google');
    await expect(google).toHaveAttribute('data-outcome', 'current');
    await expect(google.getByTestId('connect-block-google').getByTestId('connect-block-drive')).toContainText(
      'Signing in also connects Google Drive.',
    );
    await expect(google).not.toContainText('test user of Brief');

    // The window closes before the sign-in completes: Try again, and the walk moves on to the Apple Account.
    const connect = page.getByTestId('setup-connect-google');
    const takeover = page.getByTestId('browser-sign-in-takeover');
    const start = async () => {
      await connect.click();
      await expect(takeover.getByRole('heading')).toHaveText('Finish signing in', { timeout: 60_000 });
      await expect(takeover).toContainText('Sign in to Google in Chrome.');
    };
    await start();
    await takeover.getByRole('button', { name: 'Cancel' }).click();
    await expect(takeover).toHaveCount(0, { timeout: 60_000 });
    await expect(google).toHaveAttribute('data-outcome', 'current');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const focused = document.activeElement;
          return (
            focused?.matches('h1, h2, h3, main, [role="status"]') ||
            focused?.getAttribute('data-testid') === 'setup-connect-google'
          );
        }),
      )
      .toBe(true);

    await start();
    await waitForSignInWindow(profile.profileDir);
    await closeSignInWindow(profile.profileDir);
    await expect(status(page, 'google')).toHaveText('Sign-in not completed', { timeout: 60_000 });
    await expect(page.getByTestId('setup-connect-google')).toHaveText('Try again');
    const apple = page.getByTestId('setup-walk-apple');
    await expect(apple).toHaveAttribute('data-outcome', 'current');
    await expect(apple.getByTestId('connect-block-apple')).toBeVisible();
    await expect(page.getByTestId('setup-connect-apple')).toHaveText('Connect');

    // Try again, sign in and close the window: Gmail connects.
    await start();
    await signInInWindow(profile.profileDir, () =>
      running.evaluate(
        (_electron, email) => globalThis.__briefBrowserFixture!.complete('google', { email, name: 'Fixture User' }),
        'fixture-user@gmail.com',
      ),
    );
    await expect(status(page, 'google')).toHaveText('Connected', { timeout: 60_000 });
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.typed())).toBe(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('a profile with a retained account opens as usual, not Setup', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-setup-retained-e2e-')));
  const profileDir = join(dir, 'profile');
  const env = { BRIEF_GMAIL_FIXTURE: '1' };
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await open(profileDir, env));
    await expect(page.getByTestId('setup-page')).toBeVisible();
    // Connected outside Setup (no Setup recorded), imported, then disconnected keeping its records.
    const connected = page.evaluate(() => window.brief.connectConnector('gmail'));
    await signIn(app, profileDir, 'google', GOOGLE_EMAIL);
    await connected;
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBe(4);
    const accountId = await page.evaluate(
      async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.[0]?.id,
    );
    await page.evaluate(
      (id) => window.brief.disconnectConnector('gmail', { retention: 'keep', accountId: id }),
      accountId,
    );
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')), {
        timeout: 30_000,
      })
      .toMatchObject({ status: 'not-connected' });
    expect(await page.evaluate(() => window.brief.getSetup())).toBeNull();
    await app.close();
    app = undefined;

    ({ app, page } = await open(profileDir, env));
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
    expect(hashOf(page)).not.toBe('#/setup');
    await expect(page.getByTestId('setup-page')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
