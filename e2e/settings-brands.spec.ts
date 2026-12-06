/**
 * Settings by brand, then account, then app (tighten-manuscript-design,
 * specs/settings-brand-accounts) on the Gmail fixture's two mailboxes, the
 * Obsidian fixture vault (a temporary copy) and the WhatsApp fixture stub:
 * the list and its addresses (shared Back/Forward, reload), one block per Google account
 * with four apps, a whole Google account disconnected with its data kept
 * while the other keeps importing, a vault's context, WhatsApp Add and
 * Cancel, and the narrow-window drill-in. Owned temporary profile; the dev
 * bundle is not involved.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ME = 'fixture-user@gmail.com';
const WORK = 'fixture-work@example.com';
const VAULT = 'Fixture Vault';

test('Settings lists brands, their accounts and apps, and every action stays where its account is', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-settings-brands-')));
  const vault = join(dir, VAULT);
  cpSync(join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'), vault, { recursive: true });
  let app: ElectronApplication | undefined;
  const gmailRows = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.map((a) => [a.key, a.state]),
    );
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${join(dir, 'profile')}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_OBSIDIAN_FIXTURE: vault,
        BRIEF_WHATSAPP_FIXTURE: '1',
        WACLI_STUB_QR_MS: '400',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });

    // Two Google accounts, the first and then the second mailbox.
    await page.evaluate(() => window.brief.connectConnector('gmail', { backfillDays: 365 }));
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(() => gmailRows(page), { timeout: 60_000 })
      .toEqual([
        [ME, 'connected'],
        [WORK, 'connected'],
      ]);

    // The list: General opens first; a brand opens at its own address. The shared trail returns to General.
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByTestId('settings-brief-general')).toBeVisible();
    for (const key of [ME, WORK]) {
      await expect(page.getByTestId('settings-list').getByRole('link', { name: new RegExp(key) })).toBeVisible();
    }
    const content = page.getByTestId('settings-section-content');
    await expect(content).toHaveAccessibleDescription('Browse imported records');
    await content.click();
    await expect(page).toHaveURL(/#\/content(?:\?|$)/);
    await page.getByRole('button', { name: /^Back to Settings/ }).click();
    await expect(page.getByTestId('settings-brief-general')).toBeVisible();
    await page.getByTestId('settings-section-google').click();
    await expect(page).toHaveURL(/#\/settings\/google$/);
    await expect(page.getByTestId('settings-section-google')).toHaveAttribute('aria-current', 'page');
    for (const key of [ME, WORK])
      await expect(page.getByTestId(`google-account-${key}`).locator('.settings-app')).toHaveCount(4);
    await expect(page.getByTestId(`account-gmail-${ME}`)).toContainText('6 messages');
    // The fixture grants Gmail only: each account offers one Grant access to all for itself.
    await expect(page.getByTestId(`grant-google-${WORK}`)).toHaveText('Grant access to all');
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
        [ME, 'connected'],
        [WORK, 'disconnected-retained'],
      ]);
    await expect(page.getByTestId(`account-gmail-${WORK}`)).toContainText('Disconnected; imported data kept');
    await expect(page.getByTestId(`account-gmail-${ME}`)).toContainText('Connected');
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

    // WhatsApp: Add opens pairing inside Brief; Escape cancels it and links nothing.
    await page.getByTestId('settings-section-whatsapp').click();
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-pair-dialog')).toBeVisible();
    await expect(page.getByTestId('whatsapp-qr')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('whatsapp-pair-dialog')).toHaveCount(0);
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
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
