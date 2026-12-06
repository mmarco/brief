import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

test('self LID text needs authenticated Check before one explicit remaining file', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-self-lid-check-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_SCENARIO: 'self-lid-check',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await link(page);
    const account = accountId(profile)!;
    const own = '14155552699@s.whatsapp.net';
    await expect
      .poll(
        () => count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, own),
        { timeout: 30_000 },
      )
      .toBe(1);
    await openConversation(page, account, own);
    const document = join(realpathSync(profile), 'self-document.txt');
    writeFileSync(document, 'Self chat fixture document bytes\n');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, document);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    const body = 'Self LID uncertain fixture';
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='text' AND state='uncertain'"),
        { timeout: 30_000 },
      )
      .toBe(1);
    expect(
      count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='prepared'"),
    ).toBe(1);
    expect(counters(profile)).toEqual({ briefSends: 1, briefUploads: 0, briefCreates: 0 });
    const batch = page.locator('.chat-send-status__batch');
    await expect(batch).toHaveCount(1);
    await expect(batch.getByRole('button', { name: 'Send remaining parts' })).toBeDisabled();
    await batch.getByRole('button', { name: 'Check text delivery' }).click();
    await expect
      .poll(
        () => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='text' AND state='sent'"),
        { timeout: 30_000 },
      )
      .toBe(1);
    expect(
      count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='prepared'"),
    ).toBe(1);
    expect(counters(profile)).toEqual({ briefSends: 1, briefUploads: 0, briefCreates: 0 });
    await expect(batch.getByRole('button', { name: 'Send remaining parts' })).toBeEnabled();
    await batch.getByRole('button', { name: 'Send remaining parts' }).click();
    await expect.poll(() => counters(profile).briefUploads, { timeout: 30_000 }).toBe(1);
    // The legacy aggregate briefSends counter includes files; the scenario's text counter stays at one.
    expect(counters(profile).briefSends).toBe(2);
    const storeRoot = join(profile, 'whatsapp', 'stores');
    const store = readdirSync(storeRoot).find((entry) => existsSync(join(storeRoot, entry, '.fixture-state.json')))!;
    const fixtureState = JSON.parse(readFileSync(join(storeRoot, store, '.fixture-state.json'), 'utf8')) as {
      briefTexts: number;
    };
    expect(fixtureState.briefTexts).toBe(1);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'"), {
        timeout: 30_000,
      })
      .toBe(2);
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      const rows = db
        .prepare('SELECT id,kind,native_message_id FROM whatsapp_send_operations ORDER BY part_index')
        .all() as { id: string; kind: string; native_message_id: string }[];
      expect(rows.map((row) => row.kind)).toEqual(['text', 'file']);
      const textNative = JSON.parse(nativeOperation(profile, rows[0]!.id).envelope) as {
        chatJid: string;
        senderJid: string;
      };
      expect(textNative.chatJid).toBe('123456789012345@lid');
      expect(textNative.senderJid).toBe('123456789012345:1@lid');
      expect(
        (db.prepare('SELECT own_lid FROM whatsapp_stores WHERE account_id=?').get(account) as { own_lid: string })
          .own_lid,
      ).toBe(textNative.chatJid);
      expect(
        db
          .prepare(
            'SELECT chat_jid,message_id FROM whatsapp_messages WHERE account_id=? AND message_id IN (?,?) ORDER BY message_id',
          )
          .all(account, rows[0]!.native_message_id, rows[1]!.native_message_id),
      ).toEqual(
        [
          { chat_jid: own, message_id: rows[0]!.native_message_id },
          { chat_jid: own, message_id: rows[1]!.native_message_id },
        ].sort((a, b) => a.message_id.localeCompare(b.message_id)),
      );
      expect(
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests WHERE operation_id=?', rows[0]!.id),
      ).toBe(1);
      expect(
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests WHERE operation_id=?', rows[1]!.id),
      ).toBe(1);
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('an interrupted file leaves later work waiting until explicit Send remaining after relaunch', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-remaining-send-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async (barrier: string): Promise<Page> => {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      WACLI_STUB_BARRIER: barrier,
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  try {
    let page = await launch('before-dispatch');
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() =>
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
      )
      .toBe(1);
    await openConversation(page, account, ANA);
    const first = join(realpathSync(profile), 'first-document.txt');
    const second = join(realpathSync(profile), 'second-document.txt');
    writeFileSync(first, 'First private document\n');
    writeFileSync(second, 'Second private document\n');
    await app!.evaluate(
      ({ dialog }, files) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
      },
      [first, second],
    );
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='uncertain'"), {
        timeout: 30_000,
      })
      .toBe(1);
    expect(count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='prepared'")).toBe(1);
    expect(counters(profile).briefUploads).toBe(1);

    await app!.close();
    page = await launch('');
    await openConversation(page, account, ANA);
    const originalBatch = page.locator('.chat-send-status__batch').filter({ hasText: '2. File · Ready' });
    await expect(originalBatch).toHaveCount(1);
    await originalBatch.getByRole('button', { name: 'Check file delivery' }).click();
    await expect
      .poll(
        () => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='failed-before-dispatch'"),
        { timeout: 30_000 },
      )
      .toBe(1);
    const remaining = originalBatch.getByRole('button', { name: 'Send remaining parts' });
    await expect(remaining).toBeVisible();
    expect(counters(profile).briefUploads).toBe(1);
    await remaining.click();
    await expect(page.getByText(/preceding-unresolved/)).toBeVisible();
    expect(counters(profile).briefUploads).toBe(1);
    await originalBatch.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => counters(profile).briefUploads, { timeout: 30_000 }).toBe(2);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'"))
      .toBe(1);
    expect(count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='prepared'")).toBe(1);
    await expect(remaining).toBeEnabled();
    await remaining.click();
    await expect.poll(() => counters(profile).briefUploads, { timeout: 30_000 }).toBe(3);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'"))
      .toBe(2);
    const settled = counters(profile);
    await page.reload();
    await openConversation(page, account, ANA);
    await expect(page.locator('.chat-send-status__batch').filter({ hasText: '1. File · Sent' })).toHaveCount(1);
    expect(counters(profile)).toEqual(settled);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Keep, relink: no stale dispatch', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-keep-relink-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, launchEnv(profile, { WACLI_STUB_BARRIER: 'before-dispatch' }));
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
    const first = join(realpathSync(profile), 'stale-first.txt');
    const second = join(realpathSync(profile), 'stale-second.txt');
    writeFileSync(first, 'Stale first private document\n');
    writeFileSync(second, 'Stale second private document\n');
    await app.evaluate(
      ({ dialog }, files) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
      },
      [first, second],
    );
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='uncertain'"), {
        timeout: 30_000,
      })
      .toBe(1);
    expect(count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='prepared'")).toBe(1);
    expect(counters(profile).briefUploads).toBe(1);

    // Relaunch and Check: the first file failed before message dispatch, so it is retryable; the second is prepared.
    await app.close();
    app = await launchServices(profile, launchEnv(profile));
    page = await launchPage(app);
    await openConversation(page, account, ANA);
    await page.locator('.chat-send-status__batch').getByRole('button', { name: 'Check file delivery' }).click();
    await expect
      .poll(
        () => count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='failed-before-dispatch'"),
        { timeout: 30_000 },
      )
      .toBe(1);
    const before = counters(profile);
    expect(before).toEqual({ briefSends: 0, briefUploads: 1, briefCreates: 0 });
    const generation = (): number =>
      count(profile, 'SELECT generation n FROM source_connections WHERE account_id=?', account);
    const oldGeneration = generation();
    const held = await page.evaluate((id) => window.brief.whatsappBatches({ accountId: id, limit: 50 }), account);
    expect(held.rows).toHaveLength(1);
    const batch = held.rows[0]!;
    const failed = batch.operations.find((operation) => operation.state === 'failed-before-dispatch')!;
    expect(batch.operations.map((operation) => operation.state)).toEqual(['failed-before-dispatch', 'prepared']);

    // Keep releases the old helper store; relinking the same number activates a new generation and store.
    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'keep', accountId: id }),
      account,
    );
    const stores = join(profile, 'whatsapp', 'stores');
    await expect.poll(() => (existsSync(stores) ? readdirSync(stores) : []), { timeout: 10_000 }).toEqual([]);
    await link(page);
    await expect.poll(generation, { timeout: 30_000 }).toBeGreaterThan(oldGeneration);
    expect(accountId(profile)).toBe(account);
    await expect
      .poll(
        () =>
          count(profile, "SELECT COUNT(*) n FROM whatsapp_stores WHERE account_id=? AND link_state='linked'", account),
        {
          timeout: 30_000,
        },
      )
      .toBe(1);
    // The new store has dispatched nothing, and the old batch's authority cannot dispatch under it.
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    const wireBefore = count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests');
    const refusals = await page.evaluate(
      async ({ batchId, operationId, revision }) => {
        const attempt = async (action: Parameters<typeof window.brief.whatsappSendAction>[0]): Promise<string> => {
          try {
            return `resolved:${JSON.stringify(await window.brief.whatsappSendAction(action))}`;
          } catch (error) {
            return `refused:${String(error)}`;
          }
        };
        return [
          await attempt({ action: 'retry', operationId, revision, requestId: 'stale-retry' }),
          await attempt({ action: 'send-remaining', batchId, revision, requestId: 'stale-remaining' }),
        ];
      },
      { batchId: batch.id, operationId: failed.id, revision: batch.revision },
    );
    // Both are fenced by the old batch's account generation and store binding before any helper turn.
    for (const refusal of refusals) expect(refusal).toMatch(/^refused:.*whatsapp-send-account-changed/);
    // The refusals are the settled IPC answers, so these read the final state: no new helper request was journaled.
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(wireBefore);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    expect(
      count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state IN ('sending','uploading','sent')"),
    ).toBe(0);

    // Nor does a later launch resume the old work: once its sync has run, nothing old was dispatched.
    const syncs = fixtureState(profile).syncs;
    await app.close();
    app = await launchServices(profile, launchEnv(profile));
    page = await launchPage(app);
    await expect.poll(() => fixtureState(profile).syncs, { timeout: 60_000 }).toBeGreaterThan(syncs);
    await openConversation(page, account, ANA);
    await expect(
      page.locator('.chat-send-status__batch').filter({ hasText: '1. File · Failed before sending' }),
    ).toHaveCount(1);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(wireBefore);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    expect(
      count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state IN ('sending','uploading','sent')"),
    ).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
