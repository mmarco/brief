import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { settledInboxFixtures, stableInboxRead } from './helpers/inbox';

type MessageSource = 'slack' | 'imessage' | 'whatsapp';
type Selected = { source: MessageSource; recordId: string; accountId: string; conversationId: string };

const sources: MessageSource[] =
  process.platform === 'win32' ? ['slack', 'whatsapp'] : ['slack', 'imessage', 'whatsapp'];
const selectedSources =
  process.platform === 'win32' ? ['slack', 'slack', 'whatsapp'] : ['slack', 'slack', 'imessage', 'whatsapp'];
function launchFixtureApp(profile: string, env: NodeJS.ProcessEnv) {
  return process.platform === 'win32'
    ? launchServices(profile, env)
    : electron.launch({ args: ['.', '--user-data-dir=' + profile], env, timeout: 30_000 });
}
async function connectAppleMessageFixture(page: Page): Promise<void> {
  if (process.platform === 'darwin')
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
}

test('Ask messaging citations open exact held messages beside Ask and retain saved-copy access', async () => {
  test.setTimeout(240_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  const anchor = String(Math.floor(Date.now() / 86400000) * 86400000);
  const env = {
    ...process.env,
    BRIEF_SLACK_FIXTURE: '1',
    BRIEF_WHATSAPP_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    SLACRAWL_STUB_NOW: anchor,
    WACLI_STUB_NOW: anchor,
    WACLI_STUB_SCENARIO: 'chat-navigation',
    IMSG_STUB_NOW: anchor,
    WACLI_STUB_QR_MS: '100',
    BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
  };
  let app: ElectronApplication | Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async (): Promise<Page> => {
    app = await launchFixtureApp(profile, env);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const ask = async (page: Page) => {
    await page.evaluate(() => {
      location.hash = '/ask/citation-inbox';
    });
    await expect(page.getByTestId('conversation-reader-frame')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/ask/citation-inbox');
  };
  try {
    let page = await launch();
    await connectAppleMessageFixture(page);
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    for (const id of ['C2RANDOM', 'C3ENG']) await page.getByTestId(`slack-picker-${id}`).check();
    await page.getByTestId('slack-picker-save').click();
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();

    for (const source of sources) {
      await expect
        .poll(
          async () =>
            (await page.evaluate((source) => window.brief.listInboxConversations({ source, limit: 50 }), source)).rows
              .length,
          { timeout: 60_000 },
        )
        .toBeGreaterThan(0);
    }
    await settledInboxFixtures(page, sources);
    const selected: Selected[] = [];
    for (const source of sources) {
      const rows = (await page.evaluate((source) => window.brief.listInboxConversations({ source, limit: 50 }), source))
        .rows;
      for (const row of rows) {
        const target = await page.evaluate((id) => window.brief.chatRecordTarget(id), row.targetId);
        if (target?.conversation.source !== source) continue;
        const native = target.conversation.nativeConversationId;
        if (source === 'slack' && !native.startsWith('C') && !native.startsWith('D')) continue;
        if (
          source === 'slack' &&
          selected.some((saved) => saved.source === 'slack' && saved.conversationId[0] === native[0])
        )
          continue;
        selected.push({
          source,
          recordId: row.targetId,
          accountId: target.conversation.accountId,
          conversationId: native,
        });
        if (source !== 'slack' || selected.filter((saved) => saved.source === 'slack').length === 2) break;
      }
    }
    expect(selected.map((row) => row.source)).toEqual(selectedSources);
    expect(
      selected
        .filter((row) => row.source === 'slack')
        .map((row) => row.conversationId[0])
        .sort(),
    ).toEqual(['C', 'D']);

    const liveDb = new Database(join(profile, 'brief.db'), { readonly: true });
    let context: Selected | undefined;
    let prioritized: Selected | undefined;
    let prioritizedSenderContacts: string[] = [];
    try {
      const dm = selected.find((row) => row.source === 'slack' && row.conversationId.startsWith('D'))!;
      const outgoing = liveDb
        .prepare(
          "SELECT record_id FROM slack_messages WHERE account_id=? AND conversation_id=? AND direction='outgoing' AND system=0 LIMIT 1",
        )
        .get(dm.accountId, dm.conversationId) as { record_id: string } | undefined;
      if (outgoing) context = { ...dm, recordId: outgoing.record_id };
      const candidates = liveDb
        .prepare(
          "SELECT record_id FROM slack_messages WHERE direction='incoming' AND system=0 AND conversation_kind='channel' AND conversation_id<>?",
        )
        .all(
          selected.find((row) => row.source === 'slack' && row.conversationId.startsWith('C'))!.conversationId,
        ) as Array<{ record_id: string }>;
      for (const candidate of candidates) {
        const target = await page.evaluate((id) => window.brief.chatRecordTarget(id), candidate.record_id);
        if (!target || target.conversation.source !== 'slack') continue;
        prioritized = {
          source: 'slack',
          recordId: candidate.record_id,
          accountId: target.conversation.accountId,
          conversationId: target.conversation.nativeConversationId,
        };
        prioritizedSenderContacts = (
          liveDb
            .prepare(
              `SELECT DISTINCT h.contact_id FROM source_participant_identifiers p
                JOIN contact_identity_holders h ON h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value
                WHERE p.record_id=? AND p.role='sender' AND p.self=0`,
            )
            .all(candidate.record_id) as Array<{ contact_id: string }>
        ).map((row) => row.contact_id);
        break;
      }
    } finally {
      liveDb.close();
    }
    expect(context).toBeDefined();
    expect(prioritized).toBeDefined();
    expect(prioritizedSenderContacts).not.toHaveLength(0);
    // This held channel is natively muted. Explicit user choices at both
    // layers make one message eligible for Prioritized without changing Standard.
    for (const contactId of prioritizedSenderContacts)
      await page.evaluate((id) => window.brief.setContactAttention(id, 'always'), contactId);
    await page.evaluate(
      (row) =>
        window.brief.setConversationAttention({
          conversation: {
            source: 'slack',
            accountId: row.accountId,
            identity: { kind: 'native', id: row.conversationId },
          },
          level: 'always',
        }),
      prioritized!,
    );

    await app.close();
    app = undefined;
    const db = new Database(join(profile, 'brief.db'));
    try {
      const at = Date.now();
      db.prepare('UPDATE slack_messages SET mentions_self=0 WHERE account_id=? AND conversation_id=?').run(
        prioritized!.accountId,
        prioritized!.conversationId,
      );
      db.prepare('UPDATE slack_conversations SET starred=0 WHERE account_id=? AND conversation_id=?').run(
        prioritized!.accountId,
        prioritized!.conversationId,
      );
      db.prepare('UPDATE slack_threads SET subscribed=0 WHERE account_id=? AND conversation_id=?').run(
        prioritized!.accountId,
        prioritized!.conversationId,
      );
      db.prepare('DELETE FROM slack_vip_users WHERE account_id=?').run(prioritized!.accountId);
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('citation-inbox','Citation inbox',?,?,'answer')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('question','citation-inbox',NULL,0,'user','Where are the messages?','complete',?,?)",
      ).run(at, at);
      const answer =
        [...selected, context!, prioritized!]
          .map((row) => `${row.source} {{cite:content:${row.recordId}}}`)
          .join('\n\n') + '\n\nUnavailable {{cite:content:gone-message}}';
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('answer','citation-inbox','question',1,'assistant',?,'complete',?,?)",
      ).run(answer, at, at);
      const insert =
        db.prepare(`INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,sent_as)
        VALUES(?,'citation-inbox','answer',?,?,'work',?,0,? ,?,'retrieval',?,'source',?,?,1,'whole')`);
      const entry = JSON.stringify({
        timestampMissing: true,
        threadId: null,
        bodyStatus: 'ok',
        deepLink: null,
        participants: [],
        metadataLines: [],
        topics: [],
      });
      for (const [i, row] of [...selected, context!, prioritized!].entries())
        insert.run(
          `copy-${i}`,
          row.recordId,
          row.source,
          `Frozen ${row.source} ${i}`,
          entry,
          `Frozen ${row.source} message`,
          at,
          row.accountId,
          row.recordId,
        );
      insert.run(
        'copy-gone',
        'gone-message',
        'slack',
        'Frozen unavailable',
        entry,
        'Frozen unavailable message',
        at,
        selected[0]!.accountId,
        'gone-message',
      );
    } finally {
      db.close();
    }

    page = await launch();
    const scopes = await stableInboxRead(() =>
      page.evaluate(async (row) => {
        const conversation = {
          source: 'slack' as const,
          accountId: row.accountId,
          identity: { kind: 'native' as const, id: row.conversationId },
        };
        const standard = await window.brief.resolveInboxConversationTarget({
          scope: { source: 'slack', accountId: row.accountId, mode: 'standard' },
          recordId: row.recordId,
          conversation,
          context: true,
        });
        const attention = await window.brief.resolveInboxConversationTarget({
          scope: { source: 'slack', accountId: row.accountId, mode: 'prioritized', bucket: 'attention' },
          recordId: row.recordId,
          conversation,
          context: true,
        });
        return { standard, attention };
      }, prioritized!),
    );
    expect(scopes.standard).toBeNull();
    expect(scopes.attention?.recordId).toBe(prioritized!.recordId);
    await ask(page);
    const chips = page.getByTestId('ask-answer-answer').locator('a.citation-chip');
    await expect(chips).toHaveCount(selected.length + 3);
    for (const [i, row] of selected.entries()) {
      await chips.nth(i).click();
      await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
      await expect(page.locator(`[data-chat-record="${row.recordId}"]`)).toBeVisible();
      await expect.poll(() => page.evaluate(() => location.hash)).toContain(`/ask/citation-inbox?thread=copy-${i}`);
      await ask(page);
      await expect(chips).toHaveCount(selected.length + 3);
    }
    for (const [i, row] of selected.entries()) {
      await page.mouse.move(2, 2);
      await chips.nth(i).scrollIntoViewIfNeeded();
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      await chips.nth(i).hover();
      const card = page.locator('.citation-preview');
      await expect(card).toContainText(`Frozen ${row.source} ${i}`);
      await expect(card.getByTestId('citation-preview-open')).toHaveAttribute(
        'href',
        (await chips.nth(i).getAttribute('href')) ?? '',
      );
      await card.getByTestId('citation-preview-open').click();
      await expect(page.locator(`[data-chat-record="${row.recordId}"]`)).toBeVisible();
      await ask(page);
    }
    await page.mouse.move(2, 2);
    await chips.first().scrollIntoViewIfNeeded();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await chips.first().hover();
    await expect(page.getByTestId('citation-preview-title')).toContainText(`Frozen ${selected[0]!.source} 0`);
    await page.getByTestId('citation-preview-title').click();
    await expect(page.locator(`[data-chat-record="${selected[0]!.recordId}"]`)).toBeVisible();
    await ask(page);
    await chips.nth(selected.length).click();
    await expect(page.locator(`[data-chat-record="${context!.recordId}"]`)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => location.hash))
      .toContain('/ask/citation-inbox?thread=copy-' + selected.length);
    await ask(page);
    await chips.nth(selected.length + 1).click();
    await expect(page.locator(`[data-chat-record="${prioritized!.recordId}"]`)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => location.hash))
      .toContain('/ask/citation-inbox?thread=copy-' + (selected.length + 1));
    await ask(page);
    await chips.last().click();
    await expect(page.getByText('This thread is no longer available on this branch or device.')).toBeVisible();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.locator('.saved-source__body')).toContainText('Frozen unavailable message');
    await ask(page);
    await chips.first().click();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.locator('.saved-source__body')).toContainText('Frozen slack message');
    expect(await page.evaluate(() => location.hash)).not.toContain('open=inbox');
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
