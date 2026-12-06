/**
 * Outlook Mail admin approval end to end (add-microsoft-outlook-mail 12.2) over the Outlook dev fixture in its
 * `admin-approval` mode (BRIEF_OUTLOOK_MAIL_FIXTURE=admin-approval, src/main/microsoft/testing/fixtureAuth.ts): the
 * personal account is granted mail; the work account signs in, but its tenant refuses Mail.Read (AADSTS90094). Covers:
 * the work row's "Needs admin approval" state and explanation, Copy approval link (the work tenant's admin-consent
 * address on the clipboard), the Microsoft summary "Admin approval needed", a relaunch that keeps the state without
 * asking Microsoft anything or scheduling a check for the work account, and Try again, which stays refused and leaves
 * the personal account alone.
 *
 * The spec reads the fake sign-in's interactive count through the dev-only hook `globalThis.__briefOutlookFixture`
 * (src/main/devFixtures.ts); that counter is per process. Owned temporary profile on the stock Electron.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';

const PERSONAL = 'fixture-user@outlook.com';
const WORK = 'fixture-work@contoso.example';
const WORK_TENANT = '11111111-1111-1111-1111-111111111111';
const PKEY = `9188040d-6c67-4c5b-b112-36a304b66dad:${PERSONAL}`;
const WKEY = `${WORK_TENANT}:${WORK}`;
const ADMIN_APPROVAL_TEXT =
  'Your organization requires an administrator to approve Brief for mail. Copy the approval link and send it to your IT team; then choose Try again.';

/** The dev-only hook src/main/devFixtures.ts sets in main while the Outlook fixture is on (OutlookFixtureHook). */
type Hooked = typeof globalThis & { __briefOutlookFixture: { interactiveSignIns(): number } };

test('Outlook Mail: a work tenant that needs admin approval, Copy approval link, relaunch and Try again', async ({}, info) => {
  test.setTimeout(240_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-admin-e2e-')));
  let app: ElectronApplication | undefined;
  const logs: string[] = [];
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_OUTLOOK_MAIL_FIXTURE: 'admin-approval',
        BRIEF_BACKFILL_IN_PROCESS: '1',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  const accountOf = (key: string): string =>
    all<{ id: string }>("SELECT id FROM source_accounts WHERE source='outlook-mail' AND account_key=?", key)[0]!.id;
  const live = (accountId: string): number =>
    n("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", accountId);
  const lastSuccess = (accountId: string): number | null =>
    all<{ t: number | null }>(
      'SELECT last_success_at t FROM outlook_mail_account_state WHERE account_id=?',
      accountId,
    )[0]!.t;
  /** The work account's Outlook source account, and any scheduled check recorded for it. */
  const workSourceRows = (): number[] => [
    n("SELECT count(*) n FROM source_accounts WHERE source='outlook-mail' AND account_key=?", WKEY),
    n(
      `SELECT count(*) n FROM source_sync_schedule s JOIN source_accounts a ON a.id=s.account_id
       WHERE a.source='outlook-mail' AND a.account_key=?`,
      WKEY,
    ),
  ];
  const states = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.listConnectorStatus())
        .find((s) => s.id === 'outlook-mail')
        ?.accounts?.map((a) => [a.key, a.state])
        .sort(),
    );
  const interactiveSignIns = () =>
    app!.evaluate(() => (globalThis as Hooked).__briefOutlookFixture.interactiveSignIns());
  const block = (page: Page, key: string) => page.getByTestId(`microsoft-account-${key}`);
  const row = (page: Page, key: string) => page.getByTestId(`account-outlook-mail-${key}`);
  const expectWorkNeedsApproval = async (page: Page) => {
    await expect(row(page, WKEY)).toContainText('Needs admin approval', { timeout: 30_000 });
    await expect(page.getByTestId(`account-note-outlook-mail-${WKEY}`)).toHaveText(ADMIN_APPROVAL_TEXT);
    await expect(
      page.getByTestId('settings-list').getByRole('button', { name: /fixture-work.*admin approval/i }),
    ).toBeVisible();
    await expect(page.getByTestId(`copy-approval-${WKEY}`)).toHaveText('Copy approval link');
    await expect(page.getByTestId(`try-again-outlook-mail-${WKEY}`)).toBeVisible();
    // Nothing is imported for it, so there is nothing to disconnect.
    await expect(page.getByTestId(`disconnect-microsoft-${WKEY}`)).toHaveCount(0);
  };
  const bothStates = [
    [PKEY, 'connected'],
    [WKEY, 'admin-approval-needed'],
  ].sort();

  try {
    let page = await launch();

    // ── Add the personal account (mail granted), then the work account (its tenant refuses mail) ──
    await openSettings(page, 'microsoft');
    await page.getByTestId('add-microsoft').click();
    await expect(row(page, PKEY)).toContainText(/Connected · \d+ messages?/, { timeout: 60_000 });
    const personal = accountOf(PKEY);
    const personalCount = live(personal);
    expect(personalCount).toBeGreaterThan(0);
    await page.getByTestId('add-microsoft').click();
    await expect(block(page, WKEY)).toContainText('Work · contoso.example', { timeout: 60_000 });
    await expectWorkNeedsApproval(page);
    await expect.poll(() => states(page)).toEqual(bothStates);
    // The refusal is the work account's own: the personal account stays connected, and the sign-in itself was not blocked.
    await expect(row(page, PKEY)).toContainText(/Connected · \d+ messages?/);
    await expect(page.getByTestId('microsoft-sign-in-blocked')).toHaveCount(0);
    expect(workSourceRows()).toEqual([0, 0]);

    // ── Copy approval link: the work tenant's admin-consent address, for mail, on the clipboard ──
    await app!.evaluate(({ clipboard }) => clipboard.writeText(''));
    await page.getByTestId(`copy-approval-${WKEY}`).click();
    await expect(page.getByTestId(`copy-approval-${WKEY}`)).toHaveText('Link copied');
    const link = new URL(await app!.evaluate(({ clipboard }) => clipboard.readText()));
    expect(link.origin).toBe('https://login.microsoftonline.com');
    expect(link.pathname).toBe(`/${WORK_TENANT}/v2.0/adminconsent`);
    expect(link.searchParams.get('client_id')).toBe('fixture-microsoft-client');
    expect(link.searchParams.get('scope')).toBe('https://graph.microsoft.com/Mail.Read');
    // Brief opens nothing itself: the one window stays.
    expect(app!.windows()).toHaveLength(1);

    // ── Relaunch: the same state, with no sign-in or consent asked and no scheduled check for the work account ──
    const personalBefore = lastSuccess(personal)!;
    await app!.close();
    page = await launch();
    // The personal account resumes on its own; the work account is never checked (D135).
    await expect.poll(() => lastSuccess(personal), { timeout: 60_000 }).toBeGreaterThan(personalBefore);
    await expect.poll(() => states(page), { timeout: 30_000 }).toEqual(bothStates);
    await openSettings(page, 'microsoft');
    await expectWorkNeedsApproval(page);
    expect(await interactiveSignIns()).toBe(0);
    expect(workSourceRows()).toEqual([0, 0]);
    expect(app!.windows()).toHaveLength(1);

    // ── Try again: still refused in this fixture mode; the personal account is untouched ──
    await page.getByTestId(`try-again-outlook-mail-${WKEY}`).click();
    await expect.poll(() => interactiveSignIns(), { timeout: 30_000 }).toBe(1);
    await expect(page.getByTestId('cancel-outlook-mail')).toHaveCount(0, { timeout: 30_000 });
    await expectWorkNeedsApproval(page);
    await expect.poll(() => states(page)).toEqual(bothStates);
    await expect(row(page, PKEY)).toContainText(`Connected · ${personalCount} message`);
    expect(live(personal)).toBe(personalCount);
    expect(all<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', personal)).toEqual([
      { enabled: 1 },
    ]);
    expect(workSourceRows()).toEqual([0, 0]);
  } catch (error) {
    // Diagnostics only: a failure here never replaces the test's own error.
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed()) {
        await info.attach('outlook-admin-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
        await page.screenshot({ animations: 'disabled', path: info.outputPath('outlook-admin-failure.png') });
      }
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('outlook-admin-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
