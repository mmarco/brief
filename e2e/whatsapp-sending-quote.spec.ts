/**
 * A quote that its sender deleted for everyone stops Send before dispatch, on the browser path with fixture pages
 * (add-browser-session-sources task 17.7; e2e/helpers/whatsappSending.ts).
 */
import { test, expect, type ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import {
  ACCOUNT_KEY,
  ANA,
  ANA_PAGE,
  count,
  connectWhatsappFixture,
  launchWhatsappFixture,
  openConversation,
  pairWhatsappFixture,
  whatsappFixture,
} from './helpers/whatsappSending';

test.describe.configure({ timeout: 300_000 });

test('revoked quote stops Send before dispatch', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    // Ana's last message, "See you": the one that its sender deletes below.
    const source = new Database(join(dir, 'brief.db'), { readonly: true });
    const recordId = (
      source
        .prepare("SELECT record_id id FROM whatsapp_messages WHERE account_id=? AND message_id='ANA4'")
        .get(account) as {
        id: string;
      }
    ).id;
    source.close();
    const message = page.getByTestId('chat-history').locator(`[data-chat-record="${recordId}"]`);
    await expect(message).toBeVisible();
    await message.hover();
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    const body = `Revoked quote fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');

    // Between save and Send, the phone ends the session and Ana deletes her message for everyone. Sign in again: the
    // next check reads the changed chat and keeps the message as deleted at source.
    await app.close();
    ({ app, page } = await launchWhatsappFixture(dir));
    const running = app;
    const connected = await pairWhatsappFixture(
      running,
      dir,
      () => page.evaluate((accountKey) => window.brief.connectConnector('whatsapp', { accountKey }), ACCOUNT_KEY),
      { beforePairing: () => whatsappFixture(running).revoke(ANA_PAGE, 'ANA4') },
    );
    expect(connected.error).toBeUndefined();
    await expect
      .poll(
        () =>
          count(
            dir,
            "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND message_id='ANA4' AND deleted_at IS NOT NULL",
            account,
          ),
        { timeout: 120_000 },
      )
      .toBe(1);
    await openConversation(page, account, ANA);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toHaveValue(body);
    await expect(page.getByRole('button', { name: 'Remove quote', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // Refused before dispatch: the quote must be removed or replaced first.
    await expect(page.getByText(/whatsapp-quote-unavailable/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove quote', exact: true })).toBeVisible();
    expect(await whatsappFixture(app).sends()).toEqual([]);
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(0);
    expect(
      count(
        dir,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      ),
    ).toBe(0);
    // The draft and its text stay for the user to remove or replace the quote.
    await expect(composer).toHaveValue(body);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
