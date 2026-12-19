/**
 * /qa driver — Increment 12 (Gmail) through the REAL Settings UI.
 *
 * /qa targets web apps through a browser; Brief is Electron, so this spec is
 * the harness (same adaptation as e2e/qa-quick.spec.ts). It clicks what a
 * user clicks (mode radio, dropdown, Connect, Disconnect, confirm
 * dialogs) rather than calling IPC, screenshots every state into
 * .gstack/qa-reports/screenshots/, and writes an evidence log the report is
 * built from. Not a regression suite: assertions are loose on purpose so one
 * failure does not hide the rest of the evidence.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signInInWindow } from './helpers/browserSessionWindow';
import { GOOGLE_FIXTURE_EMAIL } from './helpers/googleBrowserFixture';
import { connectAppleFixture, waitForAppleCalendarPause } from './helpers/appleBrowserFixture';

/** The fixture user completes the Google sign-in in the visible window that Add Google account opened. */
const signInGoogle = (app: ElectronApplication, userDataDir: string) =>
  signInInWindow(realpathSync(userDataDir), () =>
    app.evaluate(
      (_electron, email) =>
        (
          globalThis as unknown as {
            __briefBrowserFixture: { complete(provider: string, who: { email: string; name?: string }): void };
          }
        ).__briefBrowserFixture.complete('google', { email, name: 'Fixture User' }),
      GOOGLE_FIXTURE_EMAIL,
    ),
  );

const SHOTS = '.gstack/qa-reports/screenshots';
const LOG = '.gstack/qa-reports/qa-i12-log.json';
const evidence: Array<Record<string, unknown>> = [];
const consoleErrors: Array<{ step: string; msg: string }> = [];
let step = 'boot';
function note(kind: string, data: Record<string, unknown>): void {
  evidence.push({ step, kind, ...data });
}

async function launch(env: Record<string, string>, tag: string) {
  const userDataDir = mkdtempSync(join(tmpdir(), `brief-qa-i12-${tag}-`));
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    // BRIEF_LLM_TIER is gone (D67): the stub provider is what keeps this run
    // off the network, and the Briefs feature entry picks the tier.
    env: { ...process.env, ...env },
    timeout: 30_000,
  });
  const window = await app.firstWindow();
  window.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleErrors.push({ step, msg: `[${m.type()}] ${m.text()}` });
  });
  window.on('pageerror', (e) => consoleErrors.push({ step, msg: `[pageerror] ${e.message}` }));
  window.on('dialog', (d) => {
    note('dialog', { type: d.type(), message: d.message() });
    void d.accept();
  });
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
    timeout: 15_000,
  });
  await window.setViewportSize({ width: 1200, height: 800 });
  return { app, window, userDataDir };
}
async function shot(window: Page, name: string): Promise<string> {
  const p = join(SHOTS, `i12-${name}.jpg`);
  await window.screenshot({ path: p, type: 'jpeg', quality: 60, fullPage: true });
  note('screenshot', { file: p });
  return p;
}
async function go(window: Page, hash: string): Promise<void> {
  await window.evaluate((h) => {
    location.hash = h;
  }, hash);
  await window.waitForTimeout(150);
}
async function text(window: Page, sel: string): Promise<string> {
  return (
    (await window
      .locator(sel)
      .first()
      .textContent()
      .catch(() => '')) ?? ''
  )
    .replace(/\s+/g, ' ')
    .trim();
}
/**
 * Open Settings and wait for the connector rows to paint.
 *
 * Was `switchToReal`, which clicked `input[name="mode"][value="real"]`. Seed
 * mode is gone (Inc 13) and so is that radio — the connector set is
 * unconditional now, so the rows are there as soon as Settings mounts.
 */
async function openSettings(window: Page): Promise<void> {
  await go(window, '#/settings/google');
  await window.getByTestId('settings-page').waitFor({ timeout: 10_000 });
  await window.getByTestId('settings-brand-google').waitFor({ timeout: 30_000 });
  await window.waitForTimeout(300);
}
/** Google's state (settings-brand-accounts): the brand's summary, and the source's first app row when an account exists. */
async function rowState(window: Page, id: string) {
  const row = window.locator(`[data-testid^="account-${id}-"]`).first();
  return {
    pill: await text(window, '[data-testid="settings-summary-google"]'),
    pillTitle: null,
    // No account row yet (a pending sign-in) reads as empty at once, not after the 30 s default.
    text: ((await row.textContent({ timeout: 1_000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').trim(),
  };
}

test.describe.configure({ mode: 'serial' });
test.afterAll(() => {
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(LOG, JSON.stringify({ evidence, consoleErrors }, null, 2));
});

test('A. fixture mode: full Gmail lifecycle through the UI', async () => {
  // Each fixture sign-in and the held Apple Calendar run add time to the walk.
  test.setTimeout(360_000);
  mkdirSync(SHOTS, { recursive: true });
  const { app, window, userDataDir } = await launch(
    { BRIEF_GMAIL_FIXTURE: '1', BRIEF_APPLE_MAIL_FIXTURE: '1' },
    'fixture',
  );
  try {
    step = 'A1-settings-first-paint';
    await go(window, '#/settings/google');
    await window.getByTestId('settings-page').waitFor({ timeout: 10_000 });
    await shot(window, 'A1-settings-first-paint');

    step = 'A2-connector-rows';
    await openSettings(window);
    note('rows', { rows: await window.locator('.settings-app__name').allTextContents() });
    note('gmail-row', await rowState(window, 'gmail'));
    // The first import window is a group of buttons: the pressed button holds the default.
    note('gmail-backfill-default', {
      value: await window
        .locator('[data-testid^="gmail-backfill-days-"][aria-pressed="true"]')
        .getAttribute('data-testid'),
    });
    await shot(window, 'A2-connector-rows');

    step = 'A3-connect-gmail';
    await window.getByTestId('gmail-backfill-days-180').click();
    await expect(window.getByTestId('gmail-backfill-days-180')).toHaveAttribute('aria-pressed', 'true');
    await window.getByTestId('add-google-account').click();
    // Add opens the visible sign-in window; the fixture user signs in and closes it.
    await signInGoogle(app, userDataDir);
    await window.locator('[data-testid^="google-account-"][data-testid$="-menu"]').first().waitFor({ timeout: 30_000 });
    await window.waitForTimeout(800);
    note('gmail-row-after-connect', await rowState(window, 'gmail'));
    note('error-banner', { text: await text(window, '.settings-page__error') });
    await shot(window, 'A3-gmail-connected');

    step = 'A4-search';
    await go(window, '#/search?q=launch');
    await window.waitForTimeout(1200);
    await shot(window, 'A4-search-launch');
    note('search-text', { text: (await text(window, 'main')).slice(0, 600) });

    step = 'A5-contact-anna';
    await go(window, '#/contacts');
    await window.waitForTimeout(600);
    await shot(window, 'A5-contacts-list');
    const anna = window.locator('a.contact-list__link', { hasText: 'Anna' }).first();
    note('contact-links', {
      anna: await anna.textContent().catch(() => null),
      count: await window.locator('a.contact-list__link').count(),
    });
    if (await anna.count()) {
      await anna.click();
      await window.waitForTimeout(2500);
      await shot(window, 'A5-contact-anna');
      note('anna-contact', { rows: await window.locator('.content-row').count() });
    }

    step = 'A6-today';
    await go(window, '#/');
    await window.waitForTimeout(800);
    await shot(window, 'A6-today');

    step = 'A7-duplicate-hint';
    if (process.platform === 'win32') {
      await expect(
        window.evaluate(() => window.brief.connectConnector('apple-mail', { backfillDays: 365 })),
      ).rejects.toThrow('source-platform-unsupported');
      note('apple-mail-capability', { available: false });
    } else {
      // The fixture user signs in to the fixture Apple Account; the missing Calendar service pauses its reader.
      note('apple-mail-connect', await connectAppleFixture(app, window, userDataDir));
      // Evidence, not a gate: the result of the Calendar check is recorded, and the walk goes on.
      note(
        'apple-account-after-calendar',
        await waitForAppleCalendarPause(window).then(
          () => ({ connected: true }),
          (error: unknown) => ({ connected: false, error: String(error).slice(0, 200) }),
        ),
      );
    }
    await go(window, '#/settings/google');
    await window.waitForTimeout(600);
    note('gmail-row-with-mail', await rowState(window, 'gmail'));
    note('hints', { hints: await window.locator('.settings-note').allTextContents() });
    await shot(window, 'A7-settings-gmail-and-mail');

    step = 'A8-dark-and-narrow';
    await window.emulateMedia({ colorScheme: 'dark' });
    await window.waitForTimeout(300);
    await shot(window, 'A8-settings-dark');
    await window.emulateMedia({ colorScheme: 'light' });
    await window.setViewportSize({ width: 760, height: 800 });
    await window.waitForTimeout(300);
    await shot(window, 'A8-settings-narrow');
    await window.setViewportSize({ width: 1200, height: 800 });

    step = 'A9-disconnect';
    await window.locator('[data-testid^="google-account-"][data-testid$="-menu"]').first().click();
    await window.locator('[data-testid^="disconnect-google-"]').first().click();
    // Disconnect opens the keep/delete dialog; this walkthrough deletes, as the old flow did.
    await window.getByTestId('delete-imported-data').check();
    await window.getByTestId('confirm-disconnect').click();
    await window.getByTestId('add-google-account').waitFor({ timeout: 15_000 });
    await window.waitForTimeout(500);
    note('gmail-row-after-disconnect', await rowState(window, 'gmail'));
    await shot(window, 'A9-gmail-disconnected');
    note('state-files', {
      tokens:
        existsSync(join(userDataDir, 'connector-state', 'google-accounts')) &&
        readdirSync(join(userDataDir, 'connector-state', 'google-accounts')).length > 0,
      cursor: existsSync(join(userDataDir, 'connector-state', 'gmail-backfill.json')),
      config: existsSync(join(userDataDir, 'connector-state', 'gmail-config.json')),
    });
    await go(window, '#/search?q=launch');
    await window.waitForTimeout(800);
    note('search-after-disconnect', { text: (await text(window, 'main')).slice(0, 300) });

    step = 'A10-reconnect-resume';
    await go(window, '#/settings/google');
    await window.getByTestId('add-google-account').click();
    // Add opens the visible sign-in window again; the fixture user signs in and closes it. The session was signed in
    // before, and it is the only unconnected Google session, so the Connect binds it at once (D3, owner decision of
    // 2026-12-08): no signed-in chooser and no second click.
    await signInGoogle(app, userDataDir);
    await window.locator('[data-testid^="google-account-"][data-testid$="-menu"]').first().waitFor({ timeout: 30_000 });
    expect(await window.locator('[data-testid^="signed-in-choice-"]').count()).toBe(0);
    await window.waitForTimeout(800);
    note('gmail-row-reconnected', await rowState(window, 'gmail'));
    await shot(window, 'A10-gmail-reconnected');
  } finally {
    await app.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
  expect(true).toBe(true);
});
