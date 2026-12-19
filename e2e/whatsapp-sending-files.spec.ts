/**
 * WhatsApp file sends on the browser path with fixture pages (add-browser-session-sources task 17.7;
 * e2e/helpers/whatsappSending.ts). Brief chooses each file in WhatsApp Web's own document chooser; the fixture records
 * each send and upload that reached it.
 */
import { expect, test, type ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import {
  ANA,
  ANA_PAGE,
  attachFiles,
  count,
  connectWhatsappFixture,
  launchWhatsappFixture,
  openConversation,
  whatsappFixture,
} from './helpers/whatsappSending';

test.describe.configure({ timeout: 240_000 });

test('native image and document fallback are distinct ordered WhatsApp file operations', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const image = join(realpathSync(dir), 'chosen-image.png');
    const document = join(realpathSync(dir), 'chosen-document.txt');
    writeFileSync(
      image,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    writeFileSync(document, 'Fixture document bytes\n');
    await attachFiles(app, page, [image, document]);
    expect(count(dir, 'SELECT COUNT(*) n FROM chat_draft_files')).toBe(2);
    await expect(page.locator('.chat-draft-files')).toContainText('chosen-image.png');
    await expect(page.locator('.chat-draft-files')).toContainText('chosen-document.txt');
    const body = `File fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='sent'"), {
        timeout: 120_000,
      })
      .toBe(2);
    expect(count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='text' AND state='sent'")).toBe(1);
    // One dispatch each, in order: the text, then the two files.
    expect((await whatsappFixture(app).sends()).map((s) => [s.chat, s.text || null, s.file?.name ?? null])).toEqual([
      [ANA_PAGE, body, null],
      [ANA_PAGE, null, 'chosen-image.png'],
      [ANA_PAGE, null, 'chosen-document.txt'],
    ]);
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const row = db
      .prepare("SELECT snapshot_json FROM whatsapp_send_batches WHERE action='send' ORDER BY created_at DESC LIMIT 1")
      .get() as { snapshot_json: string };
    db.close();
    expect(
      (JSON.parse(row.snapshot_json) as { files: Array<{ presentation: string }> }).files.map(
        (file) => file.presentation,
      ),
    ).toEqual(['image', 'document']);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('misleading media bytes show actual document presentation before file Send', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const misleading = join(realpathSync(dir), 'portrait.jpg');
    writeFileSync(misleading, 'These bytes are not an image.\n');
    await attachFiles(app, page, [misleading]);
    // The chip shows the preview result: a file WhatsApp takes as a document says so (messaging-polish D8).
    const chip = page.locator('.chat-draft-file').filter({ hasText: 'portrait.jpg' });
    const probeDb = new Database(join(dir, 'brief.db'), { readonly: true });
    const probeDraft = probeDb
      .prepare('SELECT id,revision FROM chat_drafts ORDER BY updated_at DESC LIMIT 1')
      .get() as {
      id: string;
      revision: number;
    };
    probeDb.close();
    const withoutPreview = await page.evaluate(async ({ id, revision }) => {
      try {
        await window.brief.whatsappSendAction({ action: 'accept', draftId: id, revision, requestId: 'no-preview' });
        return '';
      } catch (error) {
        return String(error);
      }
    }, probeDraft);
    expect(withoutPreview).toContain('whatsapp-send-preview-stale');
    await expect(chip).toContainText('Sends as document', { timeout: 30_000 });
    expect(await whatsappFixture(app).sends()).toEqual([]);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='sent'"), {
        timeout: 120_000,
      })
      .toBe(1);
    expect((await whatsappFixture(app).sends()).map((s) => s.file?.name)).toEqual(['portrait.jpg']);
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const operation = db.prepare("SELECT part_json FROM whatsapp_send_operations WHERE kind='file'").get() as {
      part_json: string;
    };
    db.close();
    expect((JSON.parse(operation.part_json) as { file: { presentation: string } }).file.presentation).toBe('document');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('new recipient with a file dispatches once each', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  // A number that WhatsApp lists, in a chat that Brief does not hold yet: someone who just wrote first.
  // A number that the phone-number check accepts (the fixture's 555 numbers are not valid E.164 numbers).
  const recipient = '14155550199';
  const target = `${recipient}@s.whatsapp.net`;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await whatsappFixture(app).addChat({ jid: `${recipient}@c.us`, name: 'Eve', messages: [] });
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, target)).toBe(
      0,
    );
    await page.getByLabel('New WhatsApp number').fill(`+${recipient}`);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible({ timeout: 60_000 });
    // Continue checks the number and sends nothing.
    expect(await whatsappFixture(app).sends()).toEqual([]);
    const document = join(realpathSync(dir), 'new-recipient.txt');
    writeFileSync(document, 'New recipient fixture document\n');
    await attachFiles(app, page, [document]);
    const body = `New recipient file fixture ${Date.now()}`;
    await composer.fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'"), {
        timeout: 120_000,
      })
      .toBe(2);
    expect((await whatsappFixture(app).sends()).map((s) => [s.chat, s.file?.name ?? null])).toEqual([
      [`${recipient}@c.us`, null],
      [`${recipient}@c.us`, 'new-recipient.txt'],
    ]);
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      const batches = db
        .prepare(
          "SELECT id,target_jid,recipient_target_kind FROM whatsapp_send_batches WHERE account_id=? AND action='send'",
        )
        .all(account) as { id: string; target_jid: string; recipient_target_kind: string }[];
      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({ target_jid: target, recipient_target_kind: 'new-recipient' });
      const operations = db
        .prepare('SELECT id,kind FROM whatsapp_send_operations WHERE batch_id=? ORDER BY part_index')
        .all(batches[0]!.id) as { id: string; kind: string }[];
      expect(operations.map((operation) => operation.kind)).toEqual(['text', 'file']);
      for (const operation of operations)
        expect(
          (
            db.prepare('SELECT COUNT(*) n FROM whatsapp_send_wire_requests WHERE operation_id=?').get(operation.id) as {
              n: number;
            }
          ).n,
        ).toBe(1);
    } finally {
      db.close();
    }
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
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
