import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import {
  ANCHOR,
  ANA,
  accountId,
  count,
  counters,
  fixtureState,
  launchEnv,
  launchPage,
  link,
  nativeOperation,
  openConversation,
  storeDir,
} from './helpers/whatsappSending';

// Every case owns a temporary profile. Closing Brief also waits for its fixture helper and workers.
test.describe.configure({ timeout: 150_000 });

test('explicit WhatsApp DM Send publishes one native message and reload does not send again', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-sending-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await link(page);
    await expect.poll(() => accountId(profile), { timeout: 30_000 }).not.toBeNull();
    const account = accountId(profile)!;
    await expect
      .poll(
        () => count(profile, 'SELECT count(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
        {
          timeout: 60_000,
        },
      )
      .toBe(1);
    await openConversation(page, account, ANA);
    const body = `Fixture outbound ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(counters(profile).briefSends).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) AS n FROM whatsapp_send_batches')).toBe(0);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          count(
            profile,
            "SELECT count(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
            account,
            body,
          ),
        { timeout: 30_000 },
      )
      .toBe(1);
    expect(counters(profile)).toEqual({ briefSends: 1, briefUploads: 0, briefCreates: 0 });
    await app.close();
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openConversation(page, account, ANA);
    expect(counters(profile).briefSends).toBe(1);
    const message = page.getByTestId('chat-history').locator('[data-chat-record]').first();
    await expect(message).toBeVisible();
    const recordId = (await message.getAttribute('data-chat-record'))!;
    const quotedSource = new Database(join(profile, 'brief.db'), { readonly: true });
    const quotedRow = quotedSource
      .prepare('SELECT message_id,chat_jid,body FROM whatsapp_messages WHERE record_id=?')
      .get(recordId) as { message_id: string; chat_jid: string; body: string };
    quotedSource.close();
    expect(quotedRow.message_id).toBeTruthy();
    expect(quotedRow.chat_jid).toBe(ANA);
    await message.hover();
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByText('Replying to selected WhatsApp message')).toBeVisible();
    const quoted = `Exact quote fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(quoted);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(2);
    await expect
      .poll(() =>
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=?', account, quoted),
      )
      .toBe(1);
    const proof = new Database(join(profile, 'brief.db'), { readonly: true });
    const accepted = proof
      .prepare(
        `SELECT b.snapshot_json,o.id operation_id,o.native_message_id,w.request_json,w.request_digest
         FROM whatsapp_send_batches b JOIN whatsapp_send_operations o ON o.batch_id=b.id
         JOIN whatsapp_send_wire_requests w ON w.operation_id=o.id
         WHERE b.account_id=? AND b.action='send' AND json_extract(b.snapshot_json,'$.text')=?`,
      )
      .get(account, quoted) as {
      snapshot_json: string;
      operation_id: string;
      native_message_id: string;
      request_json: string;
      request_digest: string;
    };
    const published = proof
      .prepare('SELECT message_id,quoted_message_id,body FROM whatsapp_messages WHERE account_id=? AND body=?')
      .get(account, quoted) as { message_id: string; quoted_message_id: string | null; body: string };
    proof.close();
    const snapshot = JSON.parse(accepted.snapshot_json) as {
      quote: { recordId: string; messageId: string; chatJid: string; senderJid: string };
    };
    const wire = JSON.parse(accepted.request_json) as {
      quote: { messageId: string; chatJid: string; senderJid: string };
      text: string;
    };
    expect(snapshot.quote).toMatchObject({ recordId, messageId: quotedRow.message_id, chatJid: ANA });
    expect(wire.quote).toEqual({
      messageId: quotedRow.message_id,
      chatJid: ANA,
      senderJid: snapshot.quote.senderJid,
    });
    expect(wire.text).toBe(quoted);
    const native = nativeOperation(profile, accepted.operation_id);
    expect(native.request_digest).toBe(accepted.request_digest);
    const envelope = JSON.parse(native.envelope) as {
      nativeId: string;
      wireMessage: { extendedTextMessage: { contextInfo: { stanzaId: string; remoteJid: string } } };
    };
    expect(envelope.wireMessage.extendedTextMessage.contextInfo).toMatchObject({
      stanzaId: quotedRow.message_id,
      remoteJid: ANA,
    });
    expect(published).toEqual({
      message_id: accepted.native_message_id,
      quoted_message_id: quotedRow.message_id,
      body: quoted,
    });
    expect(envelope.nativeId).toBe(published.message_id);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('second linked account sends under its own exact account and keeps the first account untouched', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-two-accounts-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async (account: string): Promise<Page> => {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_ACCOUNT: account,
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  try {
    let page = await launch('personal');
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const personal = accountId(profile)!;
    await app!.close();

    page = await launch('work');
    await link(page);
    const workKey = 'whatsapp:+14155552698';
    const workAccount = (): string | null => {
      const db = new Database(join(profile, 'brief.db'), { readonly: true });
      try {
        return (
          (db.prepare('SELECT id FROM source_accounts WHERE account_key=?').get(workKey) as { id: string } | undefined)
            ?.id ?? null
        );
      } finally {
        db.close();
      }
    };
    await expect.poll(workAccount, { timeout: 30_000 }).toBeTruthy();
    const work = workAccount()!;
    expect(work).not.toBe(personal);
    await expect
      .poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', work, ANA))
      .toBe(1);
    await openConversation(page, work, ANA);
    const body = `Work account fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () =>
          count(
            profile,
            "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
            work,
            body,
          ),
        { timeout: 30_000 },
      )
      .toBe(1);
    expect(
      count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=?', personal, body),
    ).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('link lost at Send refuses without sending', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-link-lost-send-'));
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
    const body = `Link lost fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    // After setup the phone removes the linked device. The gate is consumed by whichever helper call comes next, and
    // a running app's next call is not deterministic (a history backfill or the Send's own execute), so the loss is
    // observed by the next launch's sync: a fixed order, with the saved draft waiting for Send.
    const gate = join(storeDir(profile), '.fixture-logout');
    writeFileSync(gate, '');
    await app.close();
    app = await launchServices(profile, launchEnv(profile));
    page = await launchPage(app);
    await expect
      .poll(
        () =>
          count(profile, "SELECT COUNT(*) n FROM whatsapp_stores WHERE account_id=? AND link_state='linked'", account),
        {
          timeout: 60_000,
        },
      )
      .toBe(0);
    expect(existsSync(gate)).toBe(false);
    expect(fixtureState(profile).linked).toBe(false);
    await openConversation(page, account, ANA);
    // Status is truthful: the conversation says the link is gone and the draft is kept.
    await expect(page.getByText('WhatsApp removed Brief as a linked device.', { exact: false })).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toHaveValue(body);
    const drafts = new Database(join(profile, 'brief.db'), { readonly: true });
    const draftId = (
      drafts.prepare('SELECT id FROM chat_drafts WHERE account_id=? AND body=?').get(account, body) as { id: string }
    ).id;
    drafts.close();
    const batchesBefore = count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE draft_id=?', draftId);
    expect(batchesBefore).toBe(0);
    // Send stays clickable; main refuses it at acceptance, before any attempt exists, and says so.
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByText(/whatsapp-send-account-unavailable/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Could not start WhatsApp delivery. Your saved draft remains here.')).toBeVisible();
    // Brief-side journals, independent of the stub: no batch was accepted and no helper request was written.
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE draft_id=?', draftId)).toBe(
      batchesBefore,
    );
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_operations')).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(0);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    expect(
      count(
        profile,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      ),
    ).toBe(0);
    const native = new Database(join(storeDir(profile), 'wacli.db'), { readonly: true });
    try {
      expect((native.prepare('SELECT COUNT(*) n FROM brief_operations').get() as { n: number }).n).toBe(0);
    } finally {
      native.close();
    }
    await expect(composer).toHaveValue(body);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
