/**
 * /qa driver — Increment 12 (Gmail) through the REAL Settings UI.
 *
 * /qa targets web apps through a browser; Brief is Electron, so this spec is
 * the harness (same adaptation as e2e/qa-quick.spec.ts). It clicks what a
 * user clicks (mode radio, dropdown, Connect, Cancel, Disconnect, confirm
 * dialogs) rather than calling IPC, screenshots every state into
 * .gstack/qa-reports/screenshots/, and writes an evidence log the report is
 * built from. Not a regression suite: assertions are loose on purpose so one
 * failure does not hide the rest of the evidence.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  test.setTimeout(180_000);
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
    note('gmail-backfill-default', { value: await window.getByTestId('gmail-backfill-days').inputValue() });
    await shot(window, 'A2-connector-rows');

    step = 'A3-connect-gmail';
    await window.getByTestId('gmail-backfill-days').selectOption('180');
    await window.getByTestId('add-google-account').click();
    await window.locator('[data-testid^="disconnect-google-"]').first().waitFor({ timeout: 15_000 });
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
      await window.evaluate(() =>
        (
          window as unknown as { brief: { connectConnector(id: string, o?: unknown): Promise<unknown> } }
        ).brief.connectConnector('apple-mail', { backfillDays: 365 }),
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
    await window.locator('[data-testid^="disconnect-google-"]').first().click();
    // Disconnect opens the keep/delete dialog; this walkthrough deletes, as the old flow did.
    await window.getByTestId('delete-imported-data').check();
    await window.getByTestId('confirm-disconnect').click();
    await window.getByTestId('add-google-account').waitFor({ timeout: 15_000 });
    await window.waitForTimeout(500);
    note('gmail-row-after-disconnect', await rowState(window, 'gmail'));
    note('revoke-link', { text: await text(window, '[data-testid="revoke-gmail"]') });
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
    await window.locator('[data-testid^="disconnect-google-"]').first().waitFor({ timeout: 15_000 });
    await window.waitForTimeout(800);
    note('gmail-row-reconnected', await rowState(window, 'gmail'));
    await shot(window, 'A10-gmail-reconnected');
  } finally {
    await app.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
  expect(true).toBe(true);
});

test('B. oauth-pending: Cancel and timeout through the UI', async () => {
  test.setTimeout(120_000);
  const { app, window, userDataDir } = await launch(
    { BRIEF_GMAIL_FIXTURE: 'oauth-pending', BRIEF_GMAIL_OAUTH_TIMEOUT_MS: '6000' },
    'pending',
  );
  try {
    step = 'B1-connect-pending';
    await openSettings(window);
    await window.getByTestId('add-google-account').click();
    await window.getByTestId('cancel-gmail').waitFor({ timeout: 5_000 });
    await window.waitForTimeout(300);
    note('pending-row', await rowState(window, 'gmail'));
    note('buttons-disabled', {
      // Apple Mail's Connect lives on the Apple page now, not beside the Google sign-in.
      connectMail: await window
        .getByTestId('connect-apple-mail')
        .isDisabled({ timeout: 1_000 })
        .catch(() => null),
      cancelEnabled: await window.getByTestId('cancel-gmail').isEnabled(),
    });
    await shot(window, 'B1-gmail-pending-light');
    await window.emulateMedia({ colorScheme: 'dark' });
    await window.waitForTimeout(200);
    await shot(window, 'B1-gmail-pending-dark');
    await window.emulateMedia({ colorScheme: 'light' });

    step = 'B2-cancel';
    await window.getByTestId('cancel-gmail').click();
    await window.getByTestId('cancel-gmail').waitFor({ state: 'detached', timeout: 10_000 });
    await window.waitForTimeout(500);
    note('row-after-cancel', await rowState(window, 'gmail'));
    note('error-banner-after-cancel', { text: await text(window, '.settings-page__error') });
    note('paused-marker', { exists: existsSync(join(userDataDir, 'connector-state', 'gmail-paused')) });
    await shot(window, 'B2-after-cancel');

    step = 'B3-timeout';
    await window.getByTestId('add-google-account').click();
    await window.getByTestId('cancel-gmail').waitFor({ timeout: 5_000 });
    await window.getByTestId('cancel-gmail').waitFor({ state: 'detached', timeout: 20_000 });
    await window.waitForTimeout(500);
    note('row-after-timeout', await rowState(window, 'gmail'));
    note('error-banner-after-timeout', { text: await text(window, '.settings-page__error') });
    await shot(window, 'B3-after-timeout');
  } finally {
    await app.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
  expect(true).toBe(true);
});

test('C. no credentials: Connect explains itself', async () => {
  test.setTimeout(90_000);
  const { app, window, userDataDir } = await launch(
    { BRIEF_GMAIL_OAUTH_CLIENT_ID: '', BRIEF_GMAIL_OAUTH_CLIENT_SECRET: '' },
    'nocreds',
  );
  try {
    step = 'C1-nocreds';
    await openSettings(window);
    await window.getByTestId('add-google-account').click();
    await window.waitForTimeout(1200);
    note('row-nocreds', await rowState(window, 'gmail'));
    note('error-banner-nocreds', { text: await text(window, '.settings-page__error') });
    await shot(window, 'C1-nocreds');
  } finally {
    await app.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
  expect(true).toBe(true);
});
