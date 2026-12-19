/**
 * WhatsApp send recovery on the browser path with fixture pages (add-browser-session-sources task 17.7;
 * e2e/helpers/whatsappSending.ts). A send that WhatsApp does not acknowledge in the rendered chat is uncertain: Brief
 * never sends it again, and only an explicit Check reads the chat for it.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import {
  ANA,
  attachFiles,
  count,
  connectWhatsappFixture,
  launchWhatsappFixture,
  openConversation,
  whatsappFixture,
} from './helpers/whatsappSending';

// A write without an acknowledgement waits 30 s for WhatsApp's confirmation before it is uncertain.
test.describe.configure({ timeout: 300_000 });

function one<T>(profile: string, sql: string, ...args: unknown[]): T | undefined {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).get(...args) as T | undefined;
  } finally {
    db.close();
  }
}

const lastState = (profile: string): string | undefined =>
  one<{ state: string }>(profile, 'SELECT state FROM whatsapp_send_operations ORDER BY created_at DESC LIMIT 1')?.state;

/** The send in the conversation, shown at its place with its state under it until the import (messaging-polish D4). */
const pendingSend = (page: Page, body: string) => page.locator('[data-chat-send]').filter({ hasText: body });

async function send(page: Page, body: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
  await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

test('Check confirms an unacknowledged send once WhatsApp acknowledges it, and Keep keeps the attempt', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const body = `Recovery fixture ${Date.now()}`;
    await whatsappFixture(app).nextWrite('drop');
    await send(page, body);
    await expect.poll(() => lastState(dir), { timeout: 90_000 }).toBe('uncertain');
    expect((await whatsappFixture(app).sends()).map((s) => s.text)).toEqual([body]);
    expect(
      count(
        dir,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      ),
    ).toBe(0);

    // WhatsApp acknowledges the message; Check reads the chat and confirms it without a second send.
    await whatsappFixture(app).acknowledge();
    await pendingSend(page, body).getByRole('button', { name: 'Check delivery', exact: true }).click();
    await expect.poll(() => lastState(dir), { timeout: 60_000 }).toBe('sent');
    await expect
      .poll(() =>
        count(
          dir,
          "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
          account,
          body,
        ),
      )
      .toBe(1);
    expect(await whatsappFixture(app).sends()).toHaveLength(1);

    // Keep: the attempt and its receipt stay readable after Disconnect (complete-uat-ws08 W03-f).
    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'keep', accountId: id }),
      account,
    );
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=?', account, body)).toBe(1);
    const kept = one<{ id: string; state: string; native_message_id: string | null }>(
      dir,
      `SELECT o.id,o.state,o.native_message_id FROM whatsapp_send_operations o
       JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE b.account_id=?`,
      account,
    )!;
    expect(kept.state).toBe('sent');
    expect(kept.native_message_id).toBeTruthy();
    const receipt = one<{ receipt_json: string }>(
      dir,
      'SELECT receipt_json FROM whatsapp_send_receipts WHERE operation_id=?',
      kept.id,
    );
    expect(JSON.stringify(JSON.parse(receipt!.receipt_json))).toContain(kept.native_message_id!);
    expect(
      one<{ enabled: number }>(dir, 'SELECT enabled FROM source_connections WHERE account_id=?', account)?.enabled,
    ).toBe(0);
    const readable = await page.evaluate((id) => window.brief.whatsappBatches({ accountId: id, limit: 50 }), account);
    expect(readable.rows).toHaveLength(1);
    expect(readable.rows[0]!.operations).toEqual([
      expect.objectContaining({ id: kept.id, state: 'sent', nativeMessageId: kept.native_message_id }),
    ]);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('an unacknowledged send stays uncertain at Check and never sends again, also after a relaunch', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const body = `Uncertain fixture ${Date.now()}`;
    await whatsappFixture(app).nextWrite('drop');
    await send(page, body);
    await expect.poll(() => lastState(dir), { timeout: 90_000 }).toBe('uncertain');

    // WhatsApp still shows the clock: Check finds no acknowledged message and sends nothing.
    await pendingSend(page, body).getByRole('button', { name: 'Check delivery', exact: true }).click();
    await expect(pendingSend(page, body)).toContainText('Not confirmed by WhatsApp', { timeout: 60_000 });
    // The state shows Not confirmed before the Check ends; the button is enabled again when it ends.
    await expect(pendingSend(page, body).getByRole('button', { name: 'Check delivery', exact: true })).toBeEnabled({
      timeout: 60_000,
    });
    expect(lastState(dir)).toBe('uncertain');
    expect(await whatsappFixture(app).sends()).toHaveLength(1);

    await app.close();
    ({ app, page } = await launchWhatsappFixture(dir));
    await openConversation(page, account, ANA);
    await expect(pendingSend(page, body)).toHaveCount(1);
    await expect(pendingSend(page, body)).toContainText('Not confirmed by WhatsApp');
    expect(lastState(dir)).toBe('uncertain');
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(1);
    expect(
      count(
        dir,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      ),
    ).toBe(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('Delete removes the send work of the account, also after its draft was discarded', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  const owned = (table: string, account: string): number =>
    one<{ n: number }>(
      dir,
      `SELECT COUNT(*) n FROM ${table} t JOIN whatsapp_send_operations o ON o.id=t.operation_id
       JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE b.account_id=?`,
      account,
    )!.n;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    // The text is dispatched without an acknowledgement, so its file part stays prepared and holds a file lease.
    const file = join(realpathSync(dir), 'delete-account.txt');
    writeFileSync(file, 'Account private document\n');
    await attachFiles(app, page, [file]);
    await whatsappFixture(app).nextWrite('drop');
    await send(page, `Delete fixture ${Date.now()}`);
    const partState = (kind: string): string | undefined =>
      one<{ state: string }>(
        dir,
        `SELECT o.state FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
         WHERE b.account_id=? AND o.kind=?`,
        account,
        kind,
      )?.state;
    await expect.poll(() => partState('text'), { timeout: 90_000 }).toBe('uncertain');
    expect(partState('file')).toBe('prepared');
    // An existing conversation's composer has no Discard control; the window's own discard request does it.
    const draft = one<{ id: string; revision: number }>(
      dir,
      'SELECT id,revision FROM chat_drafts WHERE account_id=?',
      account,
    )!;
    const preparations = (): number =>
      one<{ n: number }>(dir, 'SELECT COUNT(*) n FROM whatsapp_draft_preparations WHERE draft_id=?', draft.id)!.n;
    expect(preparations()).toBe(1);
    await page.evaluate(([id, revision]) => window.brief.discardChatDraft(id, revision), [
      draft.id,
      draft.revision,
    ] as const);
    expect(one<{ n: number }>(dir, 'SELECT COUNT(*) n FROM chat_drafts WHERE id=?', draft.id)?.n).toBe(0);
    // The draft's private preparation goes with the draft; the accepted attempt's own rows do not.
    expect(preparations()).toBe(0);
    expect(one<{ n: number }>(dir, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE account_id=?', account)?.n).toBe(
      1,
    );
    const tables = [
      'whatsapp_send_authorizations',
      'whatsapp_send_wire_requests',
      'whatsapp_send_file_leases',
    ] as const;
    // Rows the Delete must remove exist before it, so each check below can fail.
    for (const table of tables) expect(owned(table, account), table).toBeGreaterThan(0);

    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'delete', accountId: id }),
      account,
    );
    await expect
      .poll(() => one<{ n: number }>(dir, 'SELECT COUNT(*) n FROM whatsapp_send_batches')?.n, { timeout: 30_000 })
      .toBe(0);
    for (const table of [...tables, 'whatsapp_send_receipts', 'whatsapp_send_operations'])
      expect(one<{ n: number }>(dir, `SELECT COUNT(*) n FROM ${table}`)!.n, table).toBe(0);
    await expect
      .poll(() => one<{ n: number }>(dir, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account)?.n, {
        timeout: 30_000,
      })
      .toBe(0);
    // Nothing was sent again: the one unacknowledged text is the only send.
    expect(await whatsappFixture(app).sends()).toHaveLength(1);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
