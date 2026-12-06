import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import { openSettings } from './helpers/settings';
import { launchServices } from './helpers/launchServices';

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
const ACCOUNT_KEY = 'whatsapp:+14155552699';
const ANA = '14155551234@s.whatsapp.net';

function one<T>(profile: string, sql: string, ...args: unknown[]): T | undefined {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).get(...args) as T | undefined;
  } finally {
    db.close();
  }
}

function sends(profile: string): number {
  const stores = join(profile, 'whatsapp', 'stores');
  if (!existsSync(stores)) return 0;
  return readdirSync(stores).reduce((total, store) => {
    const state = join(stores, store, '.fixture-state.json');
    return (
      total +
      (existsSync(state) ? ((JSON.parse(readFileSync(state, 'utf8')) as { briefSends?: number }).briefSends ?? 0) : 0)
    );
  }, 0);
}

function creates(profile: string): number {
  const stores = join(profile, 'whatsapp', 'stores');
  if (!existsSync(stores)) return 0;
  return readdirSync(stores).reduce((total, store) => {
    const state = join(stores, store, '.fixture-state.json');
    return (
      total +
      (existsSync(state)
        ? ((JSON.parse(readFileSync(state, 'utf8')) as { briefCreates?: number }).briefCreates ?? 0)
        : 0)
    );
  }, 0);
}

test('launch recovery confirms an acknowledged native send once, and Keep releases the helper store', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-send-recovery-'));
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
    let page = await launch('after-ack');
    await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    await expect
      .poll(() => one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', ACCOUNT_KEY)?.id)
      .toBeTruthy();
    const account = one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', ACCOUNT_KEY)!.id;
    await expect
      .poll(
        () => one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account)?.n,
      )
      .toBeGreaterThan(0);
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'whatsapp', accountId: account, nativeConversationId: ANA }),
    );
    const body = `Recovery fixture ${Date.now()}`;
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sends(profile), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          one<{ state: string }>(profile, 'SELECT state FROM whatsapp_send_operations ORDER BY created_at DESC LIMIT 1')
            ?.state,
      )
      .toBe('uncertain');

    await app.close();
    page = await launch('');
    await expect
      .poll(
        () =>
          one<{ state: string }>(profile, 'SELECT state FROM whatsapp_send_operations ORDER BY created_at DESC LIMIT 1')
            ?.state,
        {
          timeout: 30_000,
        },
      )
      .toBe('sent');
    await expect
      .poll(
        () =>
          one<{ n: number }>(
            profile,
            "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
            account,
            body,
          )?.n,
      )
      .toBe(1);
    expect(sends(profile)).toBe(1);

    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'keep', accountId: id }),
      account,
    );
    const stores = join(profile, 'whatsapp', 'stores');
    await expect.poll(() => (existsSync(stores) ? readdirSync(stores) : []), { timeout: 10_000 }).toEqual([]);
    expect(
      one<{ n: number }>(
        profile,
        'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=?',
        account,
        body,
      )?.n,
    ).toBe(1);
    // complete-uat-ws08 W03-f: the attempt and its receipt stay readable after the helper store is released, with no
    // reconnect.
    const kept = one<{ id: string; state: string; native_message_id: string | null }>(
      profile,
      `SELECT o.id,o.state,o.native_message_id FROM whatsapp_send_operations o
       JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE b.account_id=?`,
      account,
    )!;
    expect(kept.state).toBe('sent');
    expect(kept.native_message_id).toBeTruthy();
    const receipt = one<{ receipt_json: string }>(
      profile,
      'SELECT receipt_json FROM whatsapp_send_receipts WHERE operation_id=?',
      kept.id,
    );
    expect(receipt?.receipt_json).toBeTruthy();
    expect(JSON.stringify(JSON.parse(receipt!.receipt_json))).toContain(kept.native_message_id!);
    expect(
      one<{ enabled: number }>(profile, 'SELECT enabled FROM source_connections WHERE account_id=?', account)?.enabled,
    ).toBe(0);
    const readable = await page.evaluate((id) => window.brief.whatsappBatches({ accountId: id, limit: 50 }), account);
    expect(readable.rows).toHaveLength(1);
    expect(readable.rows[0]!.operations).toEqual([
      expect.objectContaining({ id: kept.id, state: 'sent', nativeMessageId: kept.native_message_id }),
    ]);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('dispatch without a durable acknowledgement stays uncertain and never sends again on launch', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-send-uncertain-'));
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
    let page = await launch('after-dispatch');
    await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    await expect
      .poll(() => one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', ACCOUNT_KEY)?.id)
      .toBeTruthy();
    const account = one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', ACCOUNT_KEY)!.id;
    await expect
      .poll(
        () => one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account)?.n,
      )
      .toBeGreaterThan(0);
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'whatsapp', accountId: account, nativeConversationId: ANA }),
    );
    const body = `Uncertain fixture ${Date.now()}`;
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sends(profile), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          one<{ state: string }>(profile, 'SELECT state FROM whatsapp_send_operations ORDER BY created_at DESC LIMIT 1')
            ?.state,
      )
      .toBe('uncertain');

    await app.close();
    page = await launch('');
    await expect
      .poll(
        () =>
          one<{ state: string }>(profile, 'SELECT state FROM whatsapp_send_operations ORDER BY created_at DESC LIMIT 1')
            ?.state,
        { timeout: 30_000 },
      )
      .toBe('uncertain');
    expect(sends(profile)).toBe(1);
    expect(
      one<{ n: number }>(
        profile,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      )?.n,
    ).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('acknowledged group creation recovers after a lost response without repeating the native create', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-group-recovery-'));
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
    let page = await launch('after-ack');
    await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    await expect
      .poll(() => one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', ACCOUNT_KEY)?.id)
      .toBeTruthy();
    await expect
      .poll(() => one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_messages')?.n)
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    const recipients = page.getByRole('combobox', { name: 'Add recipients' });
    await recipients.fill('Ana');
    await page.getByRole('option', { name: /Ana/ }).first().click();
    await recipients.fill('Ben');
    await page.getByRole('option', { name: /Ben/ }).first().click();
    await page.getByRole('checkbox', { name: 'Create a WhatsApp group' }).check();
    await page.getByLabel('Group name').fill('Recovered fixture group');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    expect(creates(profile)).toBe(0);
    await page.getByRole('button', { name: 'Create group', exact: true }).click();
    await expect.poll(() => creates(profile), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          one<{ state: string }>(
            profile,
            "SELECT state FROM whatsapp_send_operations WHERE kind='create-group' ORDER BY created_at DESC LIMIT 1",
          )?.state,
      )
      .toBe('uncertain');

    await app!.close();
    page = await launch('');
    await expect
      .poll(
        () =>
          one<{ state: string }>(
            profile,
            "SELECT state FROM whatsapp_send_operations WHERE kind='create-group' ORDER BY created_at DESC LIMIT 1",
          )?.state,
        { timeout: 30_000 },
      )
      .toBe('sent');
    await expect
      .poll(() => one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_created_group_catalog')?.n)
      .toBe(1);
    expect(creates(profile)).toBe(1);
    expect(
      one<{ n: number }>(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='create-group'")?.n,
    ).toBe(1);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Delete with a discarded draft keeps the work account', async () => {
  // Two links and a quit: budgeted like whatsapp-sending.spec.ts, whose two-account test does the same.
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-send-delete-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async (number: string, barrier: string): Promise<Page> => {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_ACCOUNT: number,
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      WACLI_STUB_BARRIER: barrier,
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const linkAccount = async (page: Page, key: string): Promise<string> => {
    await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    await expect
      .poll(() => one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', key)?.id, {
        timeout: 30_000,
      })
      .toBeTruthy();
    const id = one<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', key)!.id;
    await expect
      .poll(
        () =>
          one<{ n: number }>(
            profile,
            'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?',
            id,
            ANA,
          )?.n,
      )
      .toBe(1);
    return id;
  };
  const sendText = async (page: Page, account: string, body: string, file?: string): Promise<void> => {
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'whatsapp', accountId: account, nativeConversationId: ANA }),
    );
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    if (file) {
      await app!.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, file);
      await page.getByRole('button', { name: 'Attach files', exact: true }).click();
      await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    }
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const owned = (table: string, account: string): number =>
    one<{ n: number }>(
      profile,
      `SELECT COUNT(*) n FROM ${table} t JOIN whatsapp_send_operations o ON o.id=t.operation_id
       JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE b.account_id=?`,
      account,
    )!.n;
  try {
    // The personal account's text is dispatched without an acknowledgement, so its file part stays prepared and
    // holds a file lease; then its draft is discarded.
    let page = await launch('personal', 'after-dispatch');
    const personal = await linkAccount(page, ACCOUNT_KEY);
    const personalBody = `Delete personal fixture ${Date.now()}`;
    const personalFile = join(realpathSync(profile), 'delete-personal.txt');
    writeFileSync(personalFile, 'Personal account private document\n');
    await sendText(page, personal, personalBody, personalFile);
    await expect.poll(() => sends(profile), { timeout: 30_000 }).toBe(1);
    const partState = (kind: string): string | undefined =>
      one<{ state: string }>(
        profile,
        `SELECT o.state FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
         WHERE b.account_id=? AND o.kind=?`,
        personal,
        kind,
      )?.state;
    await expect.poll(() => partState('text')).toBe('uncertain');
    expect(partState('file')).toBe('prepared');
    // An existing conversation's composer has no Discard control; the window's own discard request does it.
    const draft = one<{ id: string; revision: number }>(
      profile,
      'SELECT id,revision FROM chat_drafts WHERE account_id=?',
      personal,
    )!;
    const preparations = (): number =>
      one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_draft_preparations WHERE draft_id=?', draft.id)!.n;
    expect(preparations()).toBe(1);
    await page.evaluate(([id, revision]) => window.brief.discardChatDraft(id, revision), [
      draft.id,
      draft.revision,
    ] as const);
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE id=?', draft.id)?.n).toBe(0);
    // The draft's private preparation goes with the draft; the accepted attempt's own rows do not.
    expect(preparations()).toBe(0);
    // The attempt outlives its discarded draft.
    expect(
      one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE account_id=?', personal)?.n,
    ).toBe(1);
    await app!.close();

    // The work account links and sends one acknowledged message.
    page = await launch('work', '');
    const work = await linkAccount(page, 'whatsapp:+14155552698');
    expect(work).not.toBe(personal);
    const workBody = `Delete work fixture ${Date.now()}`;
    await sendText(page, work, workBody);
    await expect
      .poll(
        () =>
          one<{ n: number }>(
            profile,
            "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
            work,
            workBody,
          )?.n,
        { timeout: 30_000 },
      )
      .toBe(1);
    expect(sends(profile)).toBe(2);
    const workBefore = {
      batches: one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE account_id=?', work)!.n,
      authorizations: owned('whatsapp_send_authorizations', work),
      receipts: owned('whatsapp_send_receipts', work),
      wire: owned('whatsapp_send_wire_requests', work),
    };
    expect(workBefore.batches).toBe(1);
    expect(workBefore.receipts).toBe(1);
    // Rows the Delete must remove exist before it, so each check below can fail.
    const personalTables = [
      'whatsapp_send_authorizations',
      'whatsapp_send_wire_requests',
      'whatsapp_send_file_leases',
    ] as const;
    for (const table of personalTables) expect(owned(table, personal), table).toBeGreaterThan(0);

    // Delete the personal account: its owned work goes; the work account's stays.
    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'delete', accountId: id }),
      personal,
    );
    await expect
      .poll(
        () =>
          one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE account_id=?', personal)?.n,
        { timeout: 30_000 },
      )
      .toBe(0);
    for (const table of [...personalTables, 'whatsapp_send_receipts'])
      // Every remaining row belongs to the work account: none of the personal account's is left behind.
      expect(one<{ n: number }>(profile, `SELECT COUNT(*) n FROM ${table}`)!.n, table).toBe(owned(table, work));
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_send_operations')!.n).toBe(
      one<{ n: number }>(
        profile,
        'SELECT COUNT(*) n FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE b.account_id=?',
        work,
      )!.n,
    );
    await expect
      .poll(
        () => one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', personal)?.n,
        {
          timeout: 30_000,
        },
      )
      .toBe(0);
    expect({
      batches: one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches WHERE account_id=?', work)!.n,
      authorizations: owned('whatsapp_send_authorizations', work),
      receipts: owned('whatsapp_send_receipts', work),
      wire: owned('whatsapp_send_wire_requests', work),
    }).toEqual(workBefore);
    expect(
      one<{ state: string }>(
        profile,
        `SELECT o.state FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
         WHERE b.account_id=?`,
        work,
      )?.state,
    ).toBe('sent');
    expect(
      one<{ n: number }>(
        profile,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        work,
        workBody,
      )?.n,
    ).toBe(1);
    expect(
      one<{ enabled: number }>(profile, 'SELECT enabled FROM source_connections WHERE account_id=?', work)?.enabled,
    ).toBe(1);
    // Only the work store remains, and nothing was sent again: its one acknowledged send is the only count left.
    const stores = join(profile, 'whatsapp', 'stores');
    await expect.poll(() => readdirSync(stores).length, { timeout: 30_000 }).toBe(1);
    expect(sends(profile)).toBe(1);
    expect(creates(profile)).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
