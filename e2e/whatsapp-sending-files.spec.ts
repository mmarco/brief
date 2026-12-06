import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import {
  ANCHOR,
  ANA,
  NEW,
  NEW_RECIPIENT,
  accountId,
  count,
  counters,
  fixtureState,
  launchEnv,
  launchPage,
  link,
  openConversation,
} from './helpers/whatsappSending';

// Every case owns a temporary profile. Closing Brief also waits for its fixture helper and workers.
test.describe.configure({ timeout: 150_000 });

test('native image and document fallback are distinct ordered WhatsApp file operations', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-file-send-'));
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
      .poll(() =>
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
      )
      .toBe(1);
    await openConversation(page, account, ANA);
    const image = join(realpathSync(profile), 'chosen-image.png');
    const document = join(realpathSync(profile), 'chosen-document.txt');
    writeFileSync(
      image,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    writeFileSync(document, 'Fixture document bytes\n');
    await app.evaluate(
      ({ dialog }, files) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
      },
      [image, document],
    );
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect.poll(() => count(profile, 'SELECT COUNT(*) n FROM chat_draft_files'), { timeout: 5_000 }).toBe(2);
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    await expect(page.locator('.chat-draft-files')).toContainText('chosen-image.png');
    await expect(page.locator('.chat-draft-files')).toContainText('chosen-document.txt');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`File fixture ${Date.now()}`);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    try {
      await expect.poll(() => counters(profile).briefUploads, { timeout: 30_000 }).toBe(2);
    } catch (error) {
      const state = new Database(join(profile, 'brief.db'), { readonly: true });
      const operations = state
        .prepare('SELECT kind,state,error_code FROM whatsapp_send_operations ORDER BY part_index')
        .all();
      state.close();
      throw new Error(
        `WhatsApp file operation diagnostic: ${JSON.stringify(operations)}; counters=${JSON.stringify(counters(profile))}`,
        { cause: error },
      );
    }
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(3);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='sent'"))
      .toBe(2);
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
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
    rmSync(profile, { recursive: true, force: true });
  }
});

test('misleading media bytes show actual document presentation before file Send', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-preview-send-'));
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
      .poll(() =>
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
      )
      .toBe(1);
    await openConversation(page, account, ANA);
    const misleading = join(realpathSync(profile), 'portrait.jpg');
    writeFileSync(misleading, 'These bytes are not an image.\n');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, misleading);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    const preview = page.getByRole('region', { name: 'WhatsApp send preview' });
    const probeDb = new Database(join(profile, 'brief.db'), { readonly: true });
    const probeDraft = probeDb
      .prepare('SELECT id,revision FROM chat_drafts ORDER BY updated_at DESC LIMIT 1')
      .get() as { id: string; revision: number };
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
    expect(counters(profile).briefUploads).toBe(0);
    await expect(preview.getByText('portrait.jpg · Document fallback')).toBeVisible({ timeout: 30_000 });
    expect(counters(profile).briefUploads).toBe(0);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => counters(profile).briefUploads, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='sent'"))
      .toBe(1);
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    const operation = db.prepare("SELECT part_json FROM whatsapp_send_operations WHERE kind='file'").get() as {
      part_json: string;
    };
    db.close();
    expect((JSON.parse(operation.part_json) as { file: { presentation: string } }).file.presentation).toBe('document');
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('new recipient with a file dispatches once each', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-number-file-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, launchEnv(profile));
    const page = await launchPage(app);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account))
      .toBeGreaterThan(0);
    expect(fixtureState(profile).briefChecks).toBe(0);
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    // The fixture's new recipient: registered on WhatsApp, held in no chat (FIXTURE_NEW_RECIPIENT).
    expect(
      count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, NEW),
    ).toBe(0);
    await page.getByLabel('New WhatsApp number').fill(`+${NEW_RECIPIENT}`);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible();
    // Continue checks only the selected number, once, and sends nothing.
    expect(fixtureState(profile).briefChecks).toBe(1);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    const document = join(realpathSync(profile), 'new-recipient.txt');
    writeFileSync(document, 'New recipient fixture document\n');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, document);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    const body = `New recipient file fixture ${Date.now()}`;
    await composer.fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => counters(profile).briefUploads, { timeout: 30_000 }).toBe(1);
    // The aggregate briefSends counter includes the file message: one text and one file dispatch.
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(2);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'"), {
        timeout: 30_000,
      })
      .toBe(2);
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      const batches = db
        .prepare(
          "SELECT id,target_jid,recipient_target_kind FROM whatsapp_send_batches WHERE account_id=? AND action='send'",
        )
        .all(account) as { id: string; target_jid: string; recipient_target_kind: string }[];
      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({ target_jid: NEW, recipient_target_kind: 'new-recipient' });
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
          profile,
          "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
          account,
          body,
        ),
      )
      .toBe(1);
    expect(counters(profile)).toEqual({ briefSends: 2, briefUploads: 1, briefCreates: 0 });
    // Only registration checks were repeated, never a send: Continue (1), the recheck at Send acceptance (1) and the
    // worker's recheck before each of the two dispatches (2).
    expect(fixtureState(profile).briefChecks).toBe(4);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
