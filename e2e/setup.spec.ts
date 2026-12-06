/**
 * First-run Setup on isolated fixture profiles (self-contained-mac-install 6.3, first-run-setup spec): an empty
 * profile opens Setup; Gmail, Apple Notes and Obsidian are checked, given 6 months and walked through Settings' own
 * connects; a relaunch after the first connect resumes at the second; Finish records the choice so the next launch
 * opens as usual, and Gmail's config holds the 6 months. A profile with a retained account never opens Setup.
 * Every launch sets BRIEF_SETUP_FIXTURE=off: playwright.config.ts otherwise reads an empty profile as Setup skipped.
 */
import { test, expect, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const SEED = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');

test.skip(process.platform !== 'darwin', 'Setup is macOS only');

async function open(dir: string, env: Record<string, string>) {
  const app = await launchServices(join(dir, 'profile'), { BRIEF_SETUP_FIXTURE: 'off', ...env });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}
const hashOf = (page: Page): string => new URL(page.url()).hash;
const status = (page: Page, key: string) => page.getByTestId(`setup-walk-${key}-status`);

test('an empty profile opens Setup, walks Gmail, Apple Notes and Obsidian with 6 months, resumes after a relaunch, and Finish opens as usual', async () => {
  test.setTimeout(240_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-setup-e2e-')));
  const vault = join(dir, 'Fixture Vault');
  cpSync(SEED, vault, { recursive: true });
  const env = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_APPLE_NOTES_FIXTURE: '1', BRIEF_OBSIDIAN_FIXTURE: vault };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    let page: Page;
    ({ app, page } = await open(dir, env));
    await expect(page.getByTestId('setup-page')).toBeVisible();
    expect(hashOf(page)).toBe('#/setup');
    expect(await page.evaluate(() => window.brief.getSetup())).toBeNull();

    // ── Checklist and import window: intent only ────────────────────────────
    for (const source of ['gmail', 'apple-notes', 'obsidian']) {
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
    // The Notes fixture's NoteStore opens, so the read-only probe Settings uses reports access.
    await expect(page.getByTestId('setup-access-status')).toHaveText('Granted');
    await page.getByTestId('setup-continue').click();

    // ── The walk: Apple first, then relaunch ───────────────────────────────
    await expect(page.getByTestId('setup-walk-apple-notes')).toHaveAttribute('data-outcome', 'current');
    await page.getByTestId('setup-connect-apple-notes').click();
    await expect(status(page, 'apple-notes')).toHaveText('Connected', { timeout: 60_000 });
    await expect(page.getByTestId('setup-walk-google')).toHaveAttribute('data-outcome', 'current');
    await expect(page.getByTestId('setup-walk-google')).toContainText('test user of Brief');
    await app.close();
    app = undefined;

    ({ app, page } = await open(dir, env));
    await expect(page.getByTestId('setup-page')).toHaveAttribute('data-step', 'connect');
    await expect(status(page, 'apple-notes')).toHaveText('Connected', { timeout: 30_000 });
    await expect(page.getByTestId('setup-walk-google')).toHaveAttribute('data-outcome', 'current');
    await page.getByTestId('setup-connect-google').click();
    await expect(status(page, 'google')).toHaveText('Connected', { timeout: 60_000 });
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
      checked: ['gmail', 'apple-notes', 'obsidian'],
      importWindow: 180,
    });
    expect(
      JSON.parse(readFileSync(join(dir, 'profile', 'connector-state', 'gmail-config.json'), 'utf8')),
    ).toMatchObject({ backfillDays: 180 });
    await app.close();
    app = undefined;

    ({ app, page } = await open(dir, env));
    await expect.poll(() => hashOf(page)).toBe('#/inbox');
    await expect(page.getByTestId('setup-page')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a profile with a retained account opens as usual, not Setup', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-setup-retained-e2e-')));
  const env = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(dir, 'absent') };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    let page: Page;
    ({ app, page } = await open(dir, env));
    await expect(page.getByTestId('setup-page')).toBeVisible();
    // Connected outside Setup (no Setup recorded), imported, then disconnected keeping its records.
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBe(6);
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

    ({ app, page } = await open(dir, env));
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
    expect(hashOf(page)).not.toBe('#/setup');
    await expect(page.getByTestId('setup-page')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
