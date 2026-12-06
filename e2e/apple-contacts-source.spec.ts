import { test, expect } from '@playwright/test';
import { launchServices } from './helpers/launchServices';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openContent, chooseFromMore, openSettings } from './helpers/settings';

test('Apple Contacts imports only source cards in an isolated fixture profile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-e2e-'));
  const env = { BRIEF_CONTACTS_FIXTURE: '1', BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1' };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = () => launchServices(dir, env);
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const before = new Database(join(dir, 'brief.db'));
    expect(before.prepare("SELECT count(*) n FROM source_accounts WHERE source='apple-contacts'").get()).toEqual({
      n: 0,
    });
    before.close();
    await openSettings(page, 'apple');
    await page.getByTestId('connect-apple-contacts').click();
    await page.getByTestId('explainer-apple-contacts').getByRole('button', { name: 'Continue' }).click();
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items.length))
      .toBe(5);
    const imported = new Database(join(dir, 'brief.db'));
    expect(imported.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
    expect(imported.prepare('SELECT count(*) n FROM contacts').get()).toEqual({ n: 0 });
    imported.close();
    await chooseFromMore(page, 'more-apple-contacts', 'reimport-apple-contacts');
    await page.getByTestId('explainer-apple-contacts').getByRole('button', { name: 'Continue' }).click();
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items.length))
      .toBe(5);
    const reimported = new Database(join(dir, 'brief.db'));
    expect(
      reimported
        .prepare("SELECT count(*) n FROM apple_contacts_card_identifiers WHERE raw_value='+1 (415) 555-9876'")
        .get(),
    ).toEqual({ n: 0 });
    reimported.close();
    // Two fixture cards share one home number and stay two cards (D9).
    const names = (await page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items)).map(
      (card) => card.displayName,
    );
    expect(names).toEqual(expect.arrayContaining(['Sam Park', 'Jo Park']));
    await openContent(page);
    await page.getByRole('tab', { name: 'Apple cards' }).click();
    // The list is ordered by generated record id and paged, so a fixed name
    // may sort onto a later page; the first card the list returns is always
    // on the first page.
    const first = names[0]!;
    await expect(page.getByText(first, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: first, exact: true }).click();
    const reader = page.getByRole('region', { name: 'Apple card detail' });
    await expect(reader.getByRole('heading', { name: first, exact: true })).toBeVisible();
    await expect(reader).toContainText('Apple Contacts');
    await expect(reader.locator('details')).not.toHaveAttribute('open');
    await expect(reader.getByText('Import details')).toBeVisible();
    await app.close();
    app = undefined;
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items.length))
      .toBe(5);
    await expect
      .poll(() => {
        const db = new Database(join(dir, 'brief.db'), { readonly: true });
        try {
          return db.prepare("SELECT count(*) n FROM contact_source_cards WHERE source='apple-contacts'").get() as {
            n: number;
          };
        } finally {
          db.close();
        }
      })
      .toEqual({ n: 5 });
    // Wait until the cards are searchable.
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.sourceSearch({ query: 'Sam Park', mode: 'lexical', k: 50 })).hits.some(
              (hit) => hit.source === 'apple-contacts',
            ),
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    // A saved chat holding a copy of the card, as a get_record tool result
    // leaves it (mcp-tool-ask): tool copies need a model to call the tool, and
    // Ask's e2e runs no model stub (D57), so the copy is written directly.
    const found = await page.evaluate(async () =>
      (await window.brief.sourceSearch({ query: 'Sam Park', mode: 'lexical', k: 50 })).hits.find(
        (hit) => hit.source === 'apple-contacts' && hit.title === 'Sam Park',
      ),
    );
    expect(found).toBeDefined();
    const sent = { chatId: 'chat-sam', userMessageId: 'u-sam', assistantMessageId: 'a-sam' };
    const seed = new Database(join(dir, 'brief.db'));
    try {
      seed
        .prepare('INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES(?,?,1,1,?)')
        .run(sent.chatId, 'Sam Park', sent.assistantMessageId);
      seed
        .prepare(
          "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES(?,?,NULL,0,'user','Sam Park','complete',1,1),(?,?,?,1,'assistant','Sam Park is a contact.','complete',2,2)",
        )
        .run(sent.userMessageId, sent.chatId, sent.assistantMessageId, sent.chatId, sent.userMessageId);
      seed
        .prepare(
          "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,result_text,record_ids_json,started_at,finished_at) VALUES('call-sam',?,?,0,'get_record','{}','ok','Sam Park',?,2,2)",
        )
        .run(sent.chatId, sent.assistantMessageId, JSON.stringify([found!.recordId]));
      seed
        .prepare(
          `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
    VALUES('copy-sam',?,?,?,'apple-contacts',?,?,0,'{"timestampMissing":true,"threadId":null,"bodyStatus":"ok","deepLink":null,"participants":[],"metadataLines":[],"topics":[]}','Sam Park card','retrieval',2,'source',?,?,?,'call-sam','whole')`,
        )
        .run(
          sent.chatId,
          sent.assistantMessageId,
          found!.recordId,
          found!.context,
          found!.title,
          found!.accountId,
          found!.recordId,
          found!.revision,
        );
    } finally {
      seed.close();
    }
    const frozen = await page.evaluate((id) => window.brief.getChat(id), sent.chatId);
    const snapshot = frozen!.items.find((item) => item.messageId === sent.assistantMessageId)!;
    expect(snapshot.entry.bodyMd).toContain('Sam Park');
    expect(snapshot.sourceRemoved).toBe(false);
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-contacts', { retention: 'keep' }),
    );
    expect(disconnected.status, disconnected.error).toBe('not-connected');
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(5);
    expect((await page.evaluate((id) => window.brief.getChat(id), sent.chatId))?.items[0]?.sourceRemoved).toBe(false);
    const kept = new Database(join(dir, 'brief.db'));
    expect(
      kept
        .prepare(
          "SELECT enabled FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source='apple-contacts'",
        )
        .get(),
    ).toEqual({ enabled: 0 });
    kept.close();
    const deleted = await page.evaluate(() => window.brief.deleteSourceData('apple-contacts'));
    expect(deleted.status, deleted.error).toBe('not-connected');
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(0);
    const after = new Database(join(dir, 'brief.db'));
    expect(after.prepare("SELECT count(*) n FROM source_accounts WHERE source='apple-contacts'").get()).toEqual({
      n: 1,
    });
    expect(after.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 0 });
    expect(after.prepare("SELECT count(*) n FROM contact_source_cards WHERE source='apple-contacts'").get()).toEqual({
      n: 0,
    });
    expect(
      after.prepare("SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'").get(),
    ).toEqual({ n: 0 });
    after.close();
    const saved = await page.evaluate((id) => window.brief.getChat(id), sent.chatId);
    expect(saved?.items[0]?.sourceRemoved).toBe(true);
    // retain-deleted-source-records: account Delete also removes the account's Ask source evidence; the copy keeps
    // its identity and shows Deleted from Brief, with none of the card's text, while the answer stays.
    expect(saved?.items[0]?.lifecycle).toBe('deleted-from-brief');
    expect(saved?.items[0]?.entry.bodyMd ?? '').not.toContain('Sam Park');
    expect(saved?.messages).toEqual(frozen?.messages);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cancelled Contacts fixture cannot publish after the worker returns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-cancel-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, { BRIEF_CONTACTS_FIXTURE: 'slow' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const connect = page.evaluate(() => window.brief.connectConnector('apple-contacts'));
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'apple-contacts')?.status,
        ),
      )
      .not.toBe('connected');
    await page.evaluate(() => window.brief.cancelConnect('apple-contacts'));
    const result = await connect;
    expect(result.status).toBe('not-connected');
    await page.waitForTimeout(2200);
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(0);
    const db = new Database(join(dir, 'brief.db'));
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 0 });
    expect(
      db
        .prepare(
          "SELECT enabled FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source='apple-contacts'",
        )
        .get(),
    ).toEqual({ enabled: 0 });
    db.close();
    const retry = await page.evaluate(() => window.brief.connectConnector('apple-contacts'));
    expect(retry.status, retry.error).toBe('connected');
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(5);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Contacts cleanup stays hidden after failure and resumes on relaunch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-cleanup-'));
  const env = { BRIEF_CONTACTS_FIXTURE: '1' };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, env);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('apple-contacts'))).status).toBe('connected');
    const path = join(dir, 'brief.db');
    const setup = new Database(path);
    setup.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved',1,1)").run();
    setup.exec(
      "CREATE TRIGGER block_apple_cleanup BEFORE UPDATE OF state ON source_records WHEN OLD.kind='apple-contacts' AND NEW.state='deleted' BEGIN SELECT RAISE(ABORT,'fixture-cleanup-failed'); END",
    );
    setup.close();
    // The shared keep/delete path (task 11.8) reports an unfinished deletion instead of failing the Disconnect.
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-contacts', { retention: 'delete' }),
    );
    expect(disconnected).toMatchObject({
      status: 'not-connected',
      error: 'Disconnection is not finished. Retry in Settings.',
      cleanup: 'pending',
    });
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(0);
    await app.close();
    app = undefined;
    const repair = new Database(path);
    repair.exec('DROP TRIGGER block_apple_cleanup');
    repair.close();
    app = await launchServices(dir, env);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(() => {
        const db = new Database(path);
        try {
          return db.prepare('SELECT count(*) n FROM apple_contacts_cards').get() as { n: number };
        } finally {
          db.close();
        }
      })
      .toEqual({ n: 0 });
    const db = new Database(path);
    expect(db.prepare("SELECT count(*) n FROM chats WHERE id='saved'").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='apple-contacts'").get()).toEqual({ n: 1 });
    db.close();
    expect((await page.evaluate(() => window.brief.connectConnector('apple-contacts'))).status).toBe('connected');
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(5);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Disconnect during a slow Contacts import fences late publication', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-race-'));
  const env = { BRIEF_CONTACTS_FIXTURE: 'slow' };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, env);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const connect = page.evaluate(() => window.brief.connectConnector('apple-contacts'));
    await page.waitForTimeout(100);
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-contacts', { retention: 'keep' }),
    );
    expect(disconnected.status, disconnected.error).toBe('not-connected');
    expect((await connect).status).toBe('not-connected');
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(0);
    await app.close();
    app = undefined;
    app = await launchServices(dir, env);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(0);
    expect((await page.evaluate(() => window.brief.connectConnector('apple-contacts'))).status).toBe('connected');
    expect((await page.evaluate(() => window.brief.listAppleSourceCards(null, 100))).items).toHaveLength(5);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Native Apple acquisition is macOS-only; retained readers and pure source contracts stay covered on Windows.
test.skip(process.platform !== 'darwin', 'Apple-only acquisition integration requires macOS');
