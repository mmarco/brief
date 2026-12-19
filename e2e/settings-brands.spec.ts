/**
 * Settings by brand, then account, then app (tighten-manuscript-design,
 * specs/settings-brand-accounts) on the fixture Gmail web app's two mailboxes
 * (signed in through the browser session), the Obsidian fixture vault (a
 * temporary copy) and the fixture WhatsApp Web: the list and its addresses
 * (shared Back/Forward, reload), one block per Google account with four apps,
 * a whole Google account disconnected with its data kept while the other keeps
 * importing, a vault's context, WhatsApp Add and a closed sign-in window, and
 * the narrow-window drill-in. Owned temporary profile; the dev bundle is not
 * involved.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { closeSignInWindow, waitForSignInWindow } from './helpers/browserSessionWindow';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';

const ME = 'fixture-user@gmail.com';
/** Any other address than the fixture user's gets the fixture's second mailbox. */
const WORK = 'fixture-work@example.com';
const VAULT = 'Fixture Vault';

/** The download state of the copy of report.pdf in the fixture user's mailbox, read from the owned profile. */
function reportCopyState(profileDir: string): string | undefined {
  const db = new Database(join(profileDir, 'brief.db'), { readonly: true });
  try {
    return (
      db
        .prepare(
          `SELECT d.state s FROM gmail_attachment_downloads d JOIN gmail_attachments a ON a.id=d.attachment_id
           JOIN source_accounts s ON s.id=d.account_id
           WHERE a.filename='report.pdf' AND s.source='gmail' AND s.account_key=?`,
        )
        .get(ME) as { s: string } | undefined
    )?.s;
  } finally {
    db.close();
  }
}

test('Settings lists brands, their accounts and apps, and every action stays where its account is', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-settings-brands-')));
  const vault = join(dir, VAULT);
  cpSync(join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'), vault, { recursive: true });
  const profileDir = join(dir, 'profile');
  let app: ElectronApplication | undefined;
  const gmailRows = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.map((a) => [a.key, a.state]),
    );
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profileDir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_OBSIDIAN_FIXTURE: vault,
        BRIEF_WHATSAPP_FIXTURE: '1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });

    // Two Google accounts, the first and then the second mailbox, each signed in in the visible window.
    await connectGoogleFixture(app, page, profileDir, ME, { backfillDays: 365 });
    // Finish the first fixture's download before the second sign-in pauses its browser session.
    await expect.poll(() => reportCopyState(profileDir), { timeout: 60_000 }).toBe('downloaded');
    await connectGoogleFixture(app, page, profileDir, WORK);
    await expect
      .poll(() => gmailRows(page), { timeout: 60_000 })
      .toEqual([
        [ME, expect.stringMatching(/^(connected|importing)$/)],
        [WORK, expect.stringMatching(/^(connected|importing)$/)],
      ]);

    // The list: General opens first; a brand opens at its own address. The shared trail returns to General.
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByTestId('settings-brief-general')).toBeVisible();
    const sourceIndex = page.getByTestId('settings-list');
    const googleIndex = page.getByTestId('settings-section-google');
    await expect(sourceIndex.getByRole('link', { name: /Google: 2 accounts/ })).toHaveCount(1);
    await expect(googleIndex).toContainText('2 accounts');
    await expect(sourceIndex.getByRole('link', { name: new RegExp(ME) })).toHaveCount(0);
    await expect(sourceIndex.getByRole('link', { name: new RegExp(WORK) })).toHaveCount(0);
    await expect(sourceIndex.locator('.settings-list__row--account')).toHaveCount(0);
    const content = page.getByTestId('settings-section-content');
    await expect(content).toHaveAccessibleDescription('Browse imported records');
    await content.click();
    await expect(page).toHaveURL(/#\/content(?:\?|$)/);
    await page.getByRole('button', { name: /^Back to Settings/ }).click();
    await expect(page.getByTestId('settings-brief-general')).toBeVisible();
    await page.getByTestId('settings-section-google').click();
    await expect(page).toHaveURL(/#\/settings\/google$/);
    await expect(page.getByTestId('settings-section-google')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('settings-page-accounts-google-toggle')).toHaveCount(0);
    await expect(page.getByTestId(`google-account-${WORK}`)).toBeVisible();
    for (const key of [ME, WORK])
      await expect(page.getByTestId(`google-account-${key}`).locator('.settings-app')).toHaveCount(4);
    // The mailbox has four messages. Check the displayed total against the current account read
    // because the separate file projection can finish after its download.
    await expect
      .poll(async () => {
        const count = await page.evaluate(
          async (key) =>
            (await window.brief.listConnectorStatus())
              .find((s) => s.id === 'gmail')
              ?.accounts?.find((a) => a.key === key)?.count,
          ME,
        );
        const text = await page.getByTestId(`account-gmail-${ME}`).innerText();
        return count !== undefined && count >= 4 && text.includes(`${count} messages`);
      })
      .toBe(true);
    // One browser sign-in connects the 4 Google apps (D13): no account offers Grant access to all.
    await expect(page.locator('[data-testid^="grant-google-"]')).toHaveCount(0);
    const history = page.getByRole('navigation', { name: 'Navigation history' });
    await history.getByRole('button', { name: /^Back to Settings/ }).click();
    await expect(page.getByTestId('settings-brief-general')).toBeVisible();
    await history.getByRole('button', { name: /^Forward to Settings/ }).click();
    await expect(page.getByTestId(`google-account-${WORK}`)).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await expect(page.getByTestId(`google-account-${WORK}`)).toBeVisible();
    await expect(history.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();

    // Disconnect one whole Google account, keeping its data; the other keeps importing. Disconnect after this
    // account's import has settled: while an import step is in progress, its row shows that step and not the
    // account state, also after Disconnect (TODOS.md, gate failures after the Assistant dock merge).
    await expect(page.getByTestId(`account-gmail-${WORK}`)).not.toContainText(/Importing|Preparing search/, {
      timeout: 60_000,
    });
    await page.getByTestId(`google-account-${WORK}-menu`).click();
    await page.getByTestId(`disconnect-google-${WORK}`).click();
    await expect(
      page.getByRole('heading', {
        name: `Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for ${WORK}?`,
      }),
    ).toBeVisible();
    await page.getByTestId('confirm-disconnect').click();
    await expect
      .poll(() => gmailRows(page), { timeout: 30_000 })
      .toEqual([
        [ME, expect.stringMatching(/^(connected|importing)$/)],
        [WORK, 'disconnected-retained'],
      ]);
    await expect(page.getByTestId(`google-account-${WORK}-status`)).toContainText('Disconnected');
    await expect(page.getByTestId(`account-gmail-${WORK}`)).toContainText(/\d+ messages/);
    await expect(page.getByTestId(`account-gmail-${WORK}`)).not.toContainText('Disconnected');
    // The other account stays connected: its account status line says so, whatever its Gmail row shows
    // (clarify-source-connection-settings D4).
    await expect(page.getByTestId(`google-account-${ME}-status`)).toHaveText('Connected');
    await expect(page.getByTestId(`disconnect-google-${WORK}`)).toHaveCount(0);

    // Obsidian: what a new vault holds is chosen before Add; the vault's context changes in place.
    await page.getByTestId('settings-section-obsidian').click();
    await expect(page.getByTestId('obsidian-context-ambiguous')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('obsidian-context-work').click();
    await page.getByTestId('add-obsidian-vault').click();
    await expect(page.getByTestId(`account-obsidian-${VAULT}`)).toBeVisible({ timeout: 60_000 });
    const vaultContext = () =>
      page.evaluate(
        async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'obsidian')?.accounts?.[0]?.context,
      );
    await expect.poll(vaultContext).toBe('work');
    await page
      .getByRole('group', { name: `What ${VAULT} is for` })
      .getByRole('button', { name: 'Personal' })
      .click();
    await expect.poll(vaultContext).toBe('personal');

    // WhatsApp: Add opens the visible sign-in window; closing it before the link adds nothing.
    await page.getByTestId('settings-section-whatsapp').click();
    await page.getByTestId('add-whatsapp-account').click();
    await waitForSignInWindow(profileDir);
    await closeSignInWindow(profileDir);
    await expect(page.getByTestId('add-whatsapp-account')).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator('[data-testid^="account-whatsapp-"]')).toHaveCount(0);

    // A narrow window: the list is its own page, and a section opens with a way back.
    await page.setViewportSize({ width: 701, height: 820 });
    await page.evaluate(() => {
      location.hash = '/settings';
    });
    await expect(page.getByTestId('settings-list')).toBeVisible();
    await expect(page.getByTestId('settings-brief-general')).toBeVisible();
    await page.setViewportSize({ width: 700, height: 820 });
    await expect(page.getByTestId('settings-brief-general')).toBeHidden();
    await page.getByTestId('settings-section-google').click();
    await expect(page.getByTestId('settings-list')).toBeHidden();
    await expect(page.getByTestId(`google-account-${ME}`)).toBeVisible();
    await page.getByRole('link', { name: '← Settings' }).click();
    await expect(page.getByTestId('settings-list')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate((key) => {
      location.hash = `/settings/google?account=${encodeURIComponent(`key:${key}`)}`;
    }, WORK);
    await expect(page.getByTestId(`google-account-${WORK}`)).toHaveAttribute('data-review-target', 'true');
    await expect(page.getByTestId(`google-account-${WORK}`)).toBeFocused();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
