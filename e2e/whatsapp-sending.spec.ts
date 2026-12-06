import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { ANCHOR, accountId, count, counters, link } from './helpers/whatsappSending';

// The keyboard Send acceptance runs in the serial foreground lane with its owned fixture profile.
test.describe.configure({ timeout: 150_000 });

test('new-number Continue verifies the recipient; duplicate Send and keyboard Send each dispatch once', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-number-send-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account))
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await page.getByLabel('New WhatsApp number').fill('+14155552672');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible();
    const first = `New number fixture ${Date.now()}`;
    await composer.fill(first);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click({ clickCount: 2 });
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() =>
        count(
          profile,
          "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
          account,
          first,
        ),
      )
      .toBe(1);

    const second = `Keyboard fixture ${Date.now()}`;
    await composer.fill(second);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.evaluate(() => {
      location.hash = '/inbox/drafts';
    });
    await page.getByTestId('inbox-outbox-list').getByText(second).click();
    const resumed = page.getByTestId('inbox-local-draft').getByRole('textbox', { name: 'Message', exact: true });
    await expect(resumed).toHaveValue(second);
    await resumed.press('ControlOrMeta+Enter');
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(2);
    await expect
      .poll(() =>
        count(
          profile,
          "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
          account,
          second,
        ),
      )
      .toBe(1);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
