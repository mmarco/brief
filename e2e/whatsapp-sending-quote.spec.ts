import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import {
  ANA,
  count,
  accountId,
  counters,
  link,
  openConversation,
  launchEnv,
  launchPage,
  storeDir,
} from './helpers/whatsappSending';

// Retain serial execution: a repeated mixed-worker trial exposed an unresolved UI timing failure.
test.describe.configure({ timeout: 150_000 });

test('revoked quote stops Send before dispatch', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-revoked-quote-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, launchEnv(profile));
    let page = await launchPage(app);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() =>
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
      )
      .toBe(1);
    await openConversation(page, account, ANA);
    const first = page.getByTestId('chat-history').locator('[data-chat-record]').first();
    await expect(first).toBeVisible();
    const recordId = (await first.getAttribute('data-chat-record'))!;
    // Hold this one message by its ID. The first row can change while the history loads, and the message that the
    // sender deletes below must be the same one that Reply quotes.
    const message = page.getByTestId('chat-history').locator(`[data-chat-record="${recordId}"]`);
    const source = new Database(join(profile, 'brief.db'), { readonly: true });
    const quoted = source
      .prepare('SELECT message_id FROM whatsapp_messages WHERE record_id=? AND deleted_at IS NULL')
      .get(recordId) as { message_id: string };
    source.close();
    expect(quoted.message_id).toBeTruthy();
    await message.hover();
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    const body = `Revoked quote fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');

    // Between save and Send, the quoted message's sender deletes it for everyone; the next sync tombstones it.
    writeFileSync(join(storeDir(profile), '.fixture-revoke'), `${quoted.message_id}\n`);
    await app.close();
    app = await launchServices(profile, launchEnv(profile));
    page = await launchPage(app);
    await expect
      .poll(
        () =>
          count(
            profile,
            'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND message_id=? AND deleted_at IS NOT NULL',
            account,
            quoted.message_id,
          ),
        { timeout: 60_000 },
      )
      .toBe(1);
    expect(existsSync(join(storeDir(profile), '.fixture-revoke'))).toBe(false);
    await openConversation(page, account, ANA);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toHaveValue(body);
    await expect(page.getByRole('button', { name: 'Remove quote', exact: true })).toBeVisible();
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await send.click();
    // Refused before dispatch: the quote must be removed or replaced first.
    await expect
      .poll(
        () =>
          page
            .getByRole('region', { name: 'Message draft' })
            .locator('[role="alert"], [role="status"]')
            .allTextContents(),
        { timeout: 30_000 },
      )
      .toEqual(expect.arrayContaining([expect.stringMatching(/whatsapp-quote-unavailable/)]));
    await expect(page.getByText(/whatsapp-quote-unavailable/)).toBeVisible();
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove quote', exact: true })).toBeVisible();
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(0);
    expect(
      count(
        profile,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      ),
    ).toBe(0);
    // The draft and its text stay for the user to remove or replace the quote.
    await expect(composer).toHaveValue(body);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
