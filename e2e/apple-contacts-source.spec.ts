/**
 * Apple Contacts through the iCloud session in fixture mode (add-browser-session-sources task 17.9):
 * `BRIEF_CONTACTS_FIXTURE=1` serves the fixture iCloud Contacts (2 cards). 1 Apple sign-in imports only source cards;
 * Content, Search and a saved chat copy read them; Keep holds them; Delete removes them and their Ask evidence; a
 * Delete that fails part way stays hidden and resumes at the next start.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectAppleFixture } from './helpers/appleBrowserFixture';
import { openContent } from './helpers/settings';

const CHECK_MS = 120_000;

test.skip(process.platform !== 'darwin', 'Apple Contacts acquisition requires macOS');

async function launch(dir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${dir}`],
    timeout: 30_000,
    env: { ...process.env, BRIEF_CONTACTS_FIXTURE: '1', BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

const cards = (page: Page) =>
  page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items.length);

test('Apple Contacts imports only source cards in an isolated fixture profile', async () => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(dir));
    const before = new Database(join(dir, 'brief.db'));
    expect(before.prepare("SELECT count(*) n FROM source_accounts WHERE source='apple-contacts'").get()).toEqual({
      n: 0,
    });
    before.close();
    const state = await connectAppleFixture(app, page, dir, 'apple-contacts');
    expect(state.status, state.error).toBe('connected');
    await expect.poll(() => cards(page), { timeout: CHECK_MS }).toBe(2);
    const imported = new Database(join(dir, 'brief.db'));
    // Only source cards: the 1 Apple connection also imports Mail, whose messages can add people; the cards add none.
    expect(imported.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 2 });
    imported.close();
    const names = (await page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items)).map(
      (card) => card.displayName,
    );
    expect(names).toEqual(expect.arrayContaining(['Dee Work', 'Eve Home']));
    await openContent(page);
    await page.getByRole('tab', { name: 'Apple cards' }).click();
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
    ({ app, page } = await launch(dir));
    await expect.poll(() => cards(page)).toBe(2);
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
      .toEqual({ n: 2 });
    // Wait until the cards are searchable.
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.sourceSearch({ query: 'Dee Work', mode: 'lexical', k: 50 })).hits.some(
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
      (await window.brief.sourceSearch({ query: 'Dee Work', mode: 'lexical', k: 50 })).hits.find(
        (hit) => hit.source === 'apple-contacts' && hit.title === 'Dee Work',
      ),
    );
    expect(found).toBeDefined();
    const sent = { chatId: 'chat-dee', userMessageId: 'u-dee', assistantMessageId: 'a-dee' };
    const seed = new Database(join(dir, 'brief.db'));
    try {
      seed
        .prepare('INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES(?,?,1,1,?)')
        .run(sent.chatId, 'Dee Work', sent.assistantMessageId);
      seed
        .prepare(
          "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES(?,?,NULL,0,'user','Dee Work','complete',1,1),(?,?,?,1,'assistant','Dee Work is a contact.','complete',2,2)",
        )
        .run(sent.userMessageId, sent.chatId, sent.assistantMessageId, sent.chatId, sent.userMessageId);
      seed
        .prepare(
          "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,result_text,record_ids_json,started_at,finished_at) VALUES('call-dee',?,?,0,'get_record','{}','ok','Dee Work',?,2,2)",
        )
        .run(sent.chatId, sent.assistantMessageId, JSON.stringify([found!.recordId]));
      seed
        .prepare(
          `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
    VALUES('copy-dee',?,?,?,'apple-contacts',?,?,0,'{"timestampMissing":true,"threadId":null,"bodyStatus":"ok","deepLink":null,"participants":[],"metadataLines":[],"topics":[]}','Dee Work card','retrieval',2,'source',?,?,?,'call-dee','whole')`,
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
    expect(snapshot.entry.bodyMd).toContain('Dee Work');
    expect(snapshot.sourceRemoved).toBe(false);
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-contacts', { retention: 'keep' }),
    );
    expect(disconnected.status, disconnected.error).toBe('not-connected');
    expect(await cards(page)).toBe(2);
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
    expect(await cards(page)).toBe(0);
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
    expect(saved?.items[0]?.entry.bodyMd ?? '').not.toContain('Dee Work');
    expect(saved?.messages).toEqual(frozen?.messages);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Contacts cleanup stays hidden after failure and resumes on relaunch', async () => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-cleanup-'));
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(dir));
    const state = await connectAppleFixture(app, page, dir, 'apple-contacts');
    expect(state.status, state.error).toBe('connected');
    await expect.poll(() => cards(page), { timeout: CHECK_MS }).toBe(2);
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
    expect(await cards(page)).toBe(0);
    await app.close();
    app = undefined;
    const repair = new Database(path);
    repair.exec('DROP TRIGGER block_apple_cleanup');
    repair.close();
    ({ app, page } = await launch(dir));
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
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
