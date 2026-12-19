import { createTestProfile } from './helpers/profileOwnership';
/**
 * mcp-tool-ask, without a model: the Ask backend chosen in Settings survives
 * a relaunch, and a saved chat opens with its tool step and numbered chips on
 * its saved copies.
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { defaultSixWithQ3Files } from './helpers/gmailFixtureMail';

// Nothing answers at this Ollama address, so no local model runs; no cloud vendor has a key.
const ENV = { BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' };

test('the Ask backend persists across a relaunch, and a saved chat renders its tool step and chips', async () => {
  test.setTimeout(120_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, ENV);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    const vendor = (id: string) => page.getByTestId(`ai-ask-backend-${id}`);
    await expect(vendor('openrouter')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ai-ask-sources')).toHaveCount(0);
    await vendor('ollama').click();
    await page.getByTestId('ai-activate-vendor').click();
    await expect(vendor('ollama')).toHaveAttribute('aria-pressed', 'true');
    // Nothing answers at this spec's Ollama address, so Settings says it is not running.
    await expect(page.getByTestId('ai-ollama-status')).toHaveAttribute('data-status', 'not-running');
    await app.close();
    app = undefined;

    // A saved tool-driven chat (no model runs in this spec): a get_record call
    // on the answer, its frozen copy, and an answer citing it.
    const db = new Database(join(dir, 'brief.db'));
    try {
      const at = Date.now();
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('saved-chat','Saved question',?,?,'a-1')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('u-1','saved-chat',NULL,0,'user','When is the launch?','complete',?,?),('a-1','saved-chat','u-1',1,'assistant','Thursday {{cite:content:gmail:rec-1}}.','complete',?,?)",
      ).run(at, at, at, at);
      db.prepare("UPDATE chat_messages SET content=? WHERE id='a-1'").run(
        '## Launch\n\nThursday {{cite:content:gmail:rec-1}}.\n\n> **Please review**\n\n| Day | Status |\n| --- | --- |\n| Thursday | ready |',
      );
      db.prepare(
        "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,result_text,record_ids_json,started_at,finished_at) VALUES('call-1','saved-chat','a-1',0,'get_record','{\"id\":\"gmail:rec-1\"}','ok','{}','[\"gmail:rec-1\"]',?,?)",
      ).run(at, at);
      // broaden-ask-tools: a thread listing, a count and a three-record read on the same answer.
      const saved = db.prepare(
        "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,result_text,record_ids_json,started_at,finished_at) VALUES(?,'saved-chat','a-1',?,?,?,'ok',?,?,?,?)",
      );
      saved.run(
        'call-2',
        1,
        'list_threads',
        '{"query":"launch"}',
        JSON.stringify({ threads: [{ threadId: 't:1' }, { threadId: 't:2' }], nextCursor: null }),
        '[]',
        at,
        at,
      );
      saved.run(
        'call-3',
        2,
        'count_records',
        '{"groupBy":"month","sources":["gmail"]}',
        JSON.stringify({
          total: 42,
          groups: [
            { month: '2026-09', count: 40 },
            { month: '2026-08', count: 2 },
          ],
          groupsNotShown: 0,
        }),
        '[]',
        at,
        at,
      );
      saved.run(
        'call-4',
        3,
        'get_record',
        '{"ids":["gmail:rec-1","gmail:rec-2","gmail:gone"]}',
        JSON.stringify({ records: [{ id: 'gmail:rec-1' }, { id: 'gmail:rec-2' }], notFound: ['gmail:gone'] }),
        '["gmail:rec-1"]',
        at,
        at,
      );
      db.prepare(
        `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
    VALUES('copy-1','saved-chat','a-1','gmail:rec-1','gmail','work','Q3 launch sync',1,'{"threadId":null,"bodyStatus":"ok","deepLink":null,"participants":[],"metadataLines":[],"topics":[]}','Can we move it to Thursday?','retrieval',?,'source','acct','gmail:rec-1',1,'call-1','whole')`,
      ).run(at);
      db.prepare("UPDATE chat_context_items SET body_snapshot=? WHERE id='copy-1'").run(
        '# Launch request\n\nCan we move it to Thursday?\n\n- Review\n- Confirm\n\n```\nkeep literal\n```',
      );
    } finally {
      db.close();
    }

    app = await launchServices(dir, ENV);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    await expect(page.getByTestId('ai-ask-backend-ollama')).toHaveAttribute('aria-pressed', 'true');

    await page.evaluate(() => {
      location.hash = '/ask/saved-chat';
    });
    await expect(page.getByTestId('ask-tool-0')).toContainText('Read records');
    await expect(page.getByTestId('ask-tool-1')).toContainText('Listed threads');
    await expect(page.getByTestId('ask-tool-1')).toContainText('2 threads');
    await expect(page.getByTestId('ask-tool-2')).toContainText('Counted records');
    await expect(page.getByTestId('ask-tool-2')).toContainText('42 records · 2 groups');
    await expect(page.getByTestId('ask-tool-3')).toContainText('3 ids');
    await expect(page.getByTestId('ask-tool-3')).toContainText('2 records · 1 not found');
    await expect(page.locator('a.citation-chip .citation-chip__number')).toHaveText('1');
    await expect(page.getByTestId('ask-answer-sources')).toHaveCount(0);
    await expect(page.locator('a.citation-chip')).toHaveAttribute('aria-label', 'Source 1: Q3 launch sync');
    await expect(page.locator('.ask-answer__text h2')).toHaveText('Launch');
    await expect(page.locator('.ask-answer__text table')).toBeVisible();
    const beforeView = await page.evaluate(() => window.brief.getChat('saved-chat'));
    await page.reload();
    await expect(page.locator('.ask-answer__text h2')).toHaveText('Launch');
    expect((await page.evaluate(() => window.brief.getChat('saved-chat')))?.messages).toEqual(beforeView?.messages);
    await page.locator('a.citation-chip').click();
    await expect(page.getByText('This thread is no longer available on this branch or device.')).toBeVisible();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.locator('.saved-source__body h1')).toHaveText('Launch request');
    await expect(page.locator('.saved-source__body')).toContainText('Can we move it to Thursday?');
    await expect(page.locator('.saved-source__body li')).toHaveCount(2);
    await expect(page.locator('.saved-source__body code')).toContainText('keep literal');
    await expect(page.getByTestId('saved-source-sent-as')).toContainText('whole record');
    await expect(page.getByRole('region', { name: 'Saved attachment information' })).toContainText(
      'Attachment information was not saved',
    );

    // A follow-up while Ollama is not running is held before Send (D10): nothing is stored and no tool runs.
    await page.getByRole('button', { name: /^Back to / }).click();
    await page.getByTestId('inbox-close-reader').click();
    await page.getByTestId('ask-question').fill('And the venue?');
    await expect(page.getByTestId('ask-caption')).toContainText('Ollama is not running on this Mac');
    await expect(page.getByTestId('ask-send')).toBeDisabled();
    await page.getByTestId('ask-question').press('Enter');
    const view = await page.evaluate(() => window.brief.getChat('saved-chat'));
    expect(view?.toolCalls.map((c) => c.id)).toEqual(['call-1', 'call-2', 'call-3', 'call-4']);
    expect(view?.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('Ask shows actual tool outcomes and a frozen media copy, then Deleted from Brief after account Delete', async () => {
  test.setTimeout(120_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(dir, { BRIEF_GMAIL_FIXTURE: '1' });
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // The default six with report.pdf on "Q3 launch sync", as the removed in-process Gmail fixture held it.
    await connectGmailDefaultSix(app, page, dir, defaultSixWithQ3Files());
    await app.close();
    app = undefined;

    // An owned fixture record stands in for a source-reported photo. No image
    // bytes are put in the chat or read by this test.
    const db = new Database(join(dir, 'brief.db'));
    let recordId = '';
    let accountId = '';
    let attachmentName = '';
    try {
      const attachment = db
        .prepare('SELECT id,record_id FROM gmail_attachments WHERE filename=? LIMIT 1')
        .get('report.pdf') as { id: string; record_id: string };
      recordId = attachment.record_id;
      db.prepare('UPDATE gmail_attachments SET filename=?,mime_type=? WHERE id=?').run(
        'fixture-photo.jpg',
        'image/jpeg',
        attachment.id,
      );
      accountId = (
        db.prepare('SELECT account_id FROM source_records WHERE id=?').get(recordId) as { account_id: string }
      ).account_id;
      attachmentName = 'fixture-photo.jpg';
      const at = Date.now();
      const facts = {
        coverage: 'complete',
        attachments: [
          {
            kind: 'image',
            filename: attachmentName,
            mimeType: 'image/jpeg',
            declaredSize: 31,
            availability: 'available',
          },
        ],
      };
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('media-chat','Photo question',?,?,'media-a')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('media-u','media-chat',NULL,0,'user','Which photo?','complete',?,?),('media-a','media-chat','media-u',1,'assistant',?,'complete',?,?)",
      ).run(at, at, `A source reported a photo {{cite:content:${recordId}}}.`, at, at);
      const calls: [string, string, object, string, string[]][] = [
        ['context', 'brief_context', {}, JSON.stringify({ accounts: [{ source: 'gmail' }], indexing: false }), []],
        [
          'people',
          'find_people',
          { query: 'Anna' },
          JSON.stringify({ people: [{ id: '1' }, { id: '2' }, { id: '3' }] }),
          [],
        ],
        [
          'list',
          'list_records',
          { mediaKind: 'image' },
          JSON.stringify({ records: [], indexing: true, scope: { mediaKind: 'image' } }),
          [],
        ],
        [
          'record',
          'get_record',
          { id: recordId },
          JSON.stringify({ id: recordId, attachments: facts, text: 'Fixture mail body' }),
          [recordId],
        ],
      ];
      const insertCall = db.prepare(
        "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,result_text,record_ids_json,started_at,finished_at) VALUES(?,'media-chat','media-a',?,?,?,'ok',?,?,?,?)",
      );
      calls.forEach(([id, name, args, result, ids], seq) =>
        insertCall.run(id, seq, name, JSON.stringify(args), result, JSON.stringify(ids), at, at),
      );
      db.prepare(
        `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
    VALUES('media-copy','media-chat','media-a',?,'gmail','work','Fixture photo',?,?,'Fixture mail body','retrieval',?,'source',?,?,1,'record','whole')`,
      ).run(
        recordId,
        at,
        JSON.stringify({
          threadId: null,
          bodyStatus: 'ok',
          deepLink: null,
          participants: [],
          metadataLines: [],
          topics: [],
          attachmentFacts: facts,
        }),
        at,
        accountId,
        recordId,
      );
      db.prepare("UPDATE chat_context_items SET body_snapshot=?,sent_as='snippet' WHERE id='media-copy'").run(
        '## Frozen photo\n\n**Source reported** a photo.\n\n*unfinished',
      );
    } finally {
      db.close();
    }

    app = await launchStockElectron(dir, { BRIEF_GMAIL_FIXTURE: '1' });
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const mediaRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('brief-media:')) mediaRequests.push(request.url());
    });
    await page.evaluate(() => {
      location.hash = '/ask/media-chat';
    });
    // refine-contact-ask-presentation D3: Tool activity is a button with aria-expanded, collapsed on a saved answer.
    const activity = page.getByRole('button', { name: 'Tool activity' }).first();
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await activity.press('Enter');
    await expect(activity).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('ask-tool-0')).toContainText('1 source');
    await expect(page.getByTestId('ask-tool-1')).toContainText('3 Contacts');
    await expect(page.getByTestId('ask-tool-2')).toContainText('0 records · indexing');
    await expect(page.getByTestId('ask-tool-3')).toContainText('1 record');
    await page.getByTestId('ask-tool-3').locator('summary').click();
    await expect(page.getByTestId('ask-tool-3').locator('.ask-tool__result-json')).toContainText(attachmentName);
    // A citation opens current content; its saved-copy action retains the exact frozen evidence.
    await page.locator('a.citation-chip').first().click();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.getByRole('region', { name: 'Saved attachment information' })).toContainText(
      `image · ${attachmentName}`,
    );
    await expect(page.locator('.saved-source__body h2')).toHaveText('Frozen photo');
    await expect(page.getByTestId('saved-source-sent-as')).toContainText('only this snippet');
    const before = await page.evaluate(() => window.brief.getChat('media-chat'));
    const removed = await page.evaluate(
      (id) => window.brief.disconnectConnector('gmail', { retention: 'delete', accountId: id }),
      accountId,
    );
    expect(removed.status).toBe('not-connected');
    await app.close();
    app = undefined;
    app = await launchStockElectron(dir, { BRIEF_GMAIL_FIXTURE: '1' });
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/ask/media-chat/sources/media-copy';
    });
    // retain-deleted-source-records: account Delete also removes the account's Ask source evidence. The copy keeps its
    // place and identity but shows Deleted from Brief, with no title, body or attachment facts; the answer stays.
    await expect(page.getByRole('heading', { level: 1, name: 'Deleted from Brief' })).toBeVisible();
    await expect(page.locator('.saved-source__body')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Saved attachment information' })).toHaveCount(0);
    await expect(page.getByText('Frozen photo')).toHaveCount(0);
    const after = await page.evaluate(() => window.brief.getChat('media-chat'));
    expect(after?.items[0]?.lifecycle).toBe('deleted-from-brief');
    expect(after?.items[0]?.entry.attachmentFacts).toBeUndefined();
    expect(before?.items[0]?.entry.attachmentFacts).toBeDefined();
    expect(after?.messages).toEqual(before?.messages);
    await expect(page.getByTestId('content-media')).toHaveCount(0);
    expect(mediaRequests).toEqual([]);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
