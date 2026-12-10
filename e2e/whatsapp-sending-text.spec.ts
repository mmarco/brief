/**
 * WhatsApp text sends on the browser path with fixture pages (add-browser-session-sources task 17.7): the test Chromium,
 * the fixture pairing page and the fixture WhatsApp Web (e2e/helpers/whatsappSending.ts). Brief fills WhatsApp Web's
 * own composer and clicks Send once; the fixture records each send that reached it.
 */
import { expect, test, type ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import {
  ANA,
  ANA_PAGE,
  count,
  connectWhatsappFixture,
  launchWhatsappFixture,
  openConversation,
  whatsappFixture,
} from './helpers/whatsappSending';

// Every case owns a temporary profile. A send waits for WhatsApp's confirmation in the rendered chat.
test.describe.configure({ timeout: 240_000 });

test('explicit WhatsApp DM Send publishes one message, Reply quotes the exact message and a relaunch sends nothing', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const body = `Fixture outbound ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(await whatsappFixture(app).sends()).toEqual([]);
    expect(count(dir, 'SELECT COUNT(*) AS n FROM whatsapp_send_batches')).toBe(0);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () =>
          count(
            dir,
            "SELECT count(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
            account,
            body,
          ),
        { timeout: 60_000 },
      )
      .toBe(1);
    expect((await whatsappFixture(app).sends()).map((s) => [s.chat, s.text])).toEqual([[ANA_PAGE, body]]);

    // ── Reply quotes the selected message: the wire request and the published message name it ──
    const message = page.getByTestId('chat-history').locator('[data-chat-record]').first();
    await expect(message).toBeVisible();
    const recordId = (await message.getAttribute('data-chat-record'))!;
    const source = new Database(join(dir, 'brief.db'), { readonly: true });
    const quotedRow = source
      .prepare('SELECT message_id,chat_jid FROM whatsapp_messages WHERE record_id=?')
      .get(recordId) as { message_id: string; chat_jid: string };
    source.close();
    expect(quotedRow.chat_jid).toBe(ANA);
    await message.hover();
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    const quoted = `Exact quote fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(quoted);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () => count(dir, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=?', account, quoted),
        {
          timeout: 60_000,
        },
      )
      .toBe(1);
    const sends = await whatsappFixture(app).sends();
    expect(sends).toHaveLength(2);
    expect(sends[1]).toMatchObject({ chat: ANA_PAGE, text: quoted, quoted: quotedRow.message_id, file: null });
    const proof = new Database(join(dir, 'brief.db'), { readonly: true });
    const accepted = proof
      .prepare(
        `SELECT b.snapshot_json,o.native_message_id,w.request_json
         FROM whatsapp_send_batches b JOIN whatsapp_send_operations o ON o.batch_id=b.id
         JOIN whatsapp_send_wire_requests w ON w.operation_id=o.id
         WHERE b.account_id=? AND b.action='send' AND json_extract(b.snapshot_json,'$.text')=?`,
      )
      .get(account, quoted) as { snapshot_json: string; native_message_id: string; request_json: string };
    const published = proof
      .prepare('SELECT message_id,quoted_message_id,body FROM whatsapp_messages WHERE account_id=? AND body=?')
      .get(account, quoted) as { message_id: string; quoted_message_id: string | null; body: string };
    proof.close();
    const snapshot = JSON.parse(accepted.snapshot_json) as { quote: { recordId: string; messageId: string } };
    const wire = JSON.parse(accepted.request_json) as { quote: { messageId: string; chatJid: string }; text: string };
    expect(snapshot.quote).toMatchObject({ recordId, messageId: quotedRow.message_id });
    expect(wire.quote).toMatchObject({ messageId: quotedRow.message_id, chatJid: ANA });
    expect(wire.text).toBe(quoted);
    expect(published).toEqual({
      message_id: accepted.native_message_id,
      quoted_message_id: quotedRow.message_id,
      body: quoted,
    });

    // ── A relaunch sends nothing again: the new fixture WhatsApp Web receives no send ──
    await app.close();
    ({ app, page } = await launchWhatsappFixture(dir));
    await openConversation(page, account, ANA);
    await expect(page.getByTestId('chat-history').locator('[data-chat-record]').first()).toBeVisible();
    expect(count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'")).toBe(2);
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(2);
    expect(await page.getByTestId('chat-history').getByText(body, { exact: true }).count()).toBe(1);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('a session that WhatsApp ended refuses Send without sending', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const body = `Session ended fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();

    // While Brief is closed, the phone removes the linked device: at the next launch WhatsApp Web shows its pairing
    // page, so the first check finds no session.
    await app.close();
    ({ app, page } = await launchWhatsappFixture(dir));
    await openConversation(page, account, ANA);
    await expect
      .poll(
        () =>
          count(dir, "SELECT count(*) n FROM browser_accounts WHERE provider='whatsapp' AND state='sign-in-needed'"),
        {
          timeout: 120_000,
        },
      )
      .toBe(1);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toHaveValue(body);
    const drafts = new Database(join(dir, 'brief.db'), { readonly: true });
    const draftId = (
      drafts.prepare('SELECT id FROM chat_drafts WHERE account_id=? AND body=?').get(account, body) as { id: string }
    ).id;
    drafts.close();

    // Send stays clickable; main refuses it at acceptance, before any attempt exists, and says so.
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByText(/whatsapp-send-account-unavailable/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Could not start WhatsApp delivery. Your saved draft remains here.')).toBeVisible();
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE draft_id=?', draftId)).toBe(0);
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_operations')).toBe(0);
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(0);
    expect(await whatsappFixture(app).sends()).toEqual([]);
    await expect(composer).toHaveValue(body);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
