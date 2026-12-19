import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { slackHarness, slackMessage, slackTs, catalogEntry, ME, party } from '../testing/slack';
import { saveChatDraft } from '../chat/chatDrafts';
import { acceptSourceRetention } from '../source/sourceRetention';
import { forgetSlackStore } from '../slack/slackAccounts';
import { inboxOutboxCounts, listInboxDrafts, listInboxSent, sentWhereSql } from './inboxOutbox';
import { INBOX_TABLE, visibleInboxAccounts } from './inboxMembership';
import { inboxHeldWhere, resolveInboxConversationTarget } from './inboxConversations';
import { CHAT_ADAPTERS } from '../chat/adapters/index';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';
import { inboxChoiceScope, type InboxOutboxPage, type InboxSourceChoice } from '../../shared/web/inboxConversations';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
import { createEmailDraft } from '../email-compose/drafts';
import { recordProviderRevision } from '../email-compose/revisions';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import { activateAccount } from '../source/sourceRepositoryHelpers';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

const all: InboxSourceChoice = { kind: 'all' };
const gmail = (key: string, labels: string[], timestamp: number) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = labels;
        p.timestamp = timestamp;
        p.threadId = `t-${key}`;
      }
    },
  });
const apple = (key: string, mailbox: string, timestamp: number) =>
  seedRecord(db, 'apple-mail', key, {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.mailboxKey = mailbox;
        p.timestamp = timestamp;
      }
    },
  });
const outgoing = (source: 'whatsapp' | 'imessage', key: string, timestamp: number) =>
  seedRecord(db, source, key, {
    edit: (p) => {
      if (p.source === source) {
        p.direction = 'outgoing';
        p.timestamp = timestamp;
      }
    },
  });
const walk = (read: (cursor?: string) => InboxOutboxPage) => {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = read(cursor);
    ids.push(...page.rows.map((r) => r.id));
    cursor = page.next ?? undefined;
  } while (cursor);
  return ids;
};

it('shows one local email copy for its exact provider draft', () => {
  const original = gmail('provider-origin', ['DRAFT'], 100);
  const other = gmail('other-provider-draft', ['DRAFT'], 200);
  const active = activateAccount(db, 'gmail', 'gmail', null, 'gmail-unavailable');
  const copy = createEmailDraft(db, {
    accountId: original.account_id,
    generation: active.connection.generation,
    provider: 'gmail',
    kind: 'draft',
    savePolicy: 'local',
    originRecordId: original.id,
    fields: { to: 'a@example.test', cc: '', bcc: '', subject: 'Copy', markdown: 'Edited in Brief' },
    now: 300,
  });
  const page = () => listInboxDrafts(db, { choice: all });
  expect(page().rows.map((row) => row.id)).toEqual([`email-draft:${copy.id}`, `record:${other.id}`]);
  expect(page().total).toBe(2);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(original.id);
  expect(page().rows.map((row) => row.id)).toEqual([`email-draft:${copy.id}`, `record:${other.id}`]);
});

it('merges Sent newest first across Gmail SENT, the Apple Mail Sent mailbox and chat outgoing', () => {
  gmail('g', ['SENT'], 500);
  gmail('in', ['INBOX'], 900);
  apple('a', 'imap://acct/Sent%20Messages', 400);
  apple('a-in', 'imap://acct/INBOX', 800);
  outgoing('whatsapp', 'w', 300);
  outgoing('imessage', 'i', 200);
  seedRecord(db, 'imessage', 'incoming', {
    edit: (p) => {
      if (p.source === 'imessage') p.timestamp = 700;
    },
  });
  const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  // Slack's stored timestamp is the whole seconds of `ts`, in ms.
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1_790_000_000, 1), from: ME, to: [party('U1')] }),
  ]);
  h.send([slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1_790_000_000, 2), from: party('U1') })]);
  const page = listInboxSent(db, { choice: all });
  expect(page.rows.map((r) => [r.source, r.kind, r.timestamp])).toEqual([
    ['slack', 'sent', 1_790_000_000_000],
    ['gmail', 'sent', 500],
    ['apple-mail', 'sent', 400],
    ['whatsapp', 'sent', 300],
    ['imessage', 'sent', 200],
  ]);
  expect(page.total).toBe(5);
  expect(page.next).toBeNull();
  const g = page.rows.find((r) => r.source === 'gmail')!;
  expect(g).toMatchObject({
    id: 'record:gmail:g',
    recordId: 'gmail:g',
    draftId: null,
    to: 'a@example.test',
    subject: 'Subject',
    excerpt: 'Hello world',
  });
  expect(g.conversation).toEqual({ source: 'gmail', accountId: g.accountId, identity: { kind: 'native', id: 't-g' } });
  // A chat's "To" is its conversation label, never a sender-written name.
  const w = page.rows.find((r) => r.source === 'whatsapp')!;
  expect(w.to).toBe('Ana');
  expect(w.subject).toBeNull();
});

it('scopes by group, source and account', () => {
  gmail('g', ['SENT'], 500);
  outgoing('whatsapp', 'w', 300);
  outgoing('whatsapp', 'w2', 301);
  const sources = (choice: InboxSourceChoice) =>
    [...new Set(listInboxSent(db, { choice }).rows.map((r) => r.source))].sort();
  expect(sources({ kind: 'group', group: 'messaging' })).toEqual(['whatsapp']);
  expect(sources({ kind: 'group', group: 'email' })).toEqual(['gmail']);
  const wa = visibleInboxAccounts(db).find((a) => a.source === 'whatsapp')!;
  expect(listInboxSent(db, { choice: { kind: 'source', source: 'whatsapp', accountId: wa.id } }).total).toBe(2);
  expect(listInboxSent(db, { choice: { kind: 'source', source: 'gmail', accountId: null } }).total).toBe(1);
});

it('pages over equal timestamps without repeats or gaps', () => {
  for (let i = 0; i < 30; i++) gmail(`g${i}`, ['SENT'], 500);
  for (let i = 0; i < 30; i++) outgoing('whatsapp', `w${i}`, 500);
  const ids = walk((cursor) => listInboxSent(db, { choice: all, limit: 25, ...(cursor ? { cursor } : {}) }));
  expect(ids).toHaveLength(60);
  expect(new Set(ids).size).toBe(60);
  expect(ids).toEqual([...ids].sort((a, b) => Buffer.compare(Buffer.from(b), Buffer.from(a))));
  // A cursor is bound to its tab and source choice.
  const next = listInboxSent(db, { choice: all, limit: 25 }).next!;
  // decodeChatCursor's refusal, which every bc1 cursor (attention, outbox) shares.
  expect(() => listInboxSent(db, { choice: { kind: 'group', group: 'email' }, cursor: next })).toThrow(
    'invalid-chat-cursor',
  );
  expect(() => listInboxDrafts(db, { choice: all, cursor: next })).toThrow('invalid-chat-cursor');
});

it('lists local chat drafts beside Gmail and Apple Mail drafts, flagged by kind', () => {
  const r = seedRecord(db, 'imessage', 'm');
  saveChatDraft(
    db,
    {
      target: {
        source: 'imessage',
        accountId: r.account_id,
        nativeConversationId: 'chat',
        parentId: null,
        recipients: [],
      },
      revision: 0,
      body: 'Local words',
    },
    900,
  );
  gmail('gd', ['DRAFT'], 800);
  apple('ad', 'imap://acct/Drafts', 700);
  apple('as', 'imap://acct/Sent', 600);
  const page = listInboxDrafts(db, { choice: all });
  expect(page.rows.map((x) => [x.kind, x.source])).toEqual([
    ['local-draft', 'imessage'],
    ['mail-draft', 'gmail'],
    ['mail-draft', 'apple-mail'],
  ]);
  expect(page.rows[0]).toMatchObject({ recordId: null, conversation: null, excerpt: 'Local words', timestamp: 900 });
  expect(page.rows[0]!.draftId).toBeTruthy();
  expect(page.rows[0]!.id).toBe(`draft:${page.rows[0]!.draftId}`);
  expect(page.rows[1]).toMatchObject({ draftId: null, recordId: 'gmail:gd', id: 'record:gmail:gd' });
  expect(page.total).toBe(3);
  // Messaging only: the local draft, never a mail draft.
  expect(listInboxDrafts(db, { choice: { kind: 'group', group: 'messaging' } }).rows.map((x) => x.kind)).toEqual([
    'local-draft',
  ]);
  const counts = visibleInboxAccounts(db).map((a) => inboxOutboxCounts(db, a));
  expect(counts.reduce((n, c) => n + c.drafts, 0)).toBe(3);
  expect(counts.reduce((n, c) => n + c.sent, 0)).toBe(1);
});

it('pages private mail drafts beside imported drafts and merges only an exact verified binding', () => {
  const held = gmail('held', ['DRAFT'], 700);
  gmail('same-subject', ['DRAFT'], 650);
  expect(activateAccount(db, 'gmail', 'gmail', null, 'unavailable').account.id).toBe(held.account_id);
  const connection = db
    .prepare('SELECT generation FROM source_connections WHERE account_id=?')
    .get(held.account_id) as {
    generation: number;
  };
  const fields = { to: 'ana@example.test', cc: '', bcc: '', subject: 'Subject', markdown: 'Private words' };
  const privateDraft = createEmailDraft(db, {
    provider: 'gmail',
    accountId: held.account_id,
    generation: connection.generation,
    kind: 'new',
    fields,
    now: 900,
  });
  const first = listInboxDrafts(db, { choice: all, limit: 1 });
  expect(first.rows[0]).toMatchObject({
    id: `email-draft:${privateDraft.id}`,
    kind: 'email-draft',
    recordId: null,
    draftId: privateDraft.id,
    subject: 'Subject',
    excerpt: 'Private words',
  });
  expect(walk((cursor) => listInboxDrafts(db, { choice: all, limit: 1, ...(cursor ? { cursor } : {}) }))).toHaveLength(
    3,
  );

  const messageId = (
    db.prepare('SELECT message_id FROM gmail_messages WHERE record_id=?').get(held.id) as { message_id: string }
  ).message_id;
  const snapshot: ProviderDraftSnapshot = {
    binding: {
      provider: 'gmail',
      accountId: held.account_id,
      generation: connection.generation,
      draftId: 'native-draft',
      messageId,
    },
    revision: { provider: 'gmail', token: 'r1', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Subject',
      html: '<p>Private words</p>',
      text: 'Private words',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
  recordProviderRevision(db, {
    draftId: privateDraft.id,
    operationId: 'save',
    localRevision: 1,
    snapshot,
    stage: 'committed',
    now: 901,
  });
  const merged = listInboxDrafts(db, { choice: all, limit: 25 });
  expect(merged.rows.map((row) => row.id)).toEqual([`email-draft:${privateDraft.id}`, 'record:gmail:same-subject']);
  expect(merged.total).toBe(2);
  expect(
    inboxOutboxCounts(
      db,
      visibleInboxAccounts(db).find((account) => account.id === held.account_id)!,
    ).drafts,
  ).toBe(2);
  expect(listInboxDrafts(db, { choice: { kind: 'group', group: 'messaging' } }).rows).toEqual([]);
});

// Value: protects=Drafts lists what the user wrote; fails_when=a new mail draft that the user never filled is listed and
// counted as "To No recipient"; why_new=70 such rows in the real Drafts list (2026-12-15); seam=listInboxDrafts
it('leaves an untouched new mail draft out of the list and the count', () => {
  const held = gmail('held', ['DRAFT'], 700);
  activateAccount(db, 'gmail', 'gmail', null, 'unavailable');
  const { generation } = db
    .prepare('SELECT generation FROM source_connections WHERE account_id=?')
    .get(held.account_id) as {
    generation: number;
  };
  const base = {
    provider: 'gmail' as const,
    accountId: held.account_id,
    generation,
    kind: 'new' as const,
    savePolicy: 'local' as const,
  };
  const blank = { to: '', cc: '', bcc: '', subject: '', markdown: '' };
  const untouched = createEmailDraft(db, { ...base, fields: blank, now: 900 });
  const addressed = createEmailDraft(db, { ...base, fields: { ...blank, to: 'ana@example.test' }, now: 901 });
  const before = listInboxDrafts(db, { choice: all, limit: 5 }).total;
  const ids = walk((cursor) => listInboxDrafts(db, { choice: all, limit: 5, ...(cursor ? { cursor } : {}) }));
  expect(ids).toContain(`email-draft:${addressed.id}`);
  expect(ids).not.toContain(`email-draft:${untouched.id}`);
  db.prepare("UPDATE email_compose_drafts SET state='discarded' WHERE id=?").run(untouched.id);
  expect(listInboxDrafts(db, { choice: all, limit: 5 }).total).toBe(before);
});

it('keeps a retained Slack draft readable after disconnect', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-retained-draft-reader-'));
  const writer = open(join(dir, 'brief.db'));
  try {
    const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], writer);
    h.send([slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1_790_000_000), from: ME })]);
    saveChatDraft(
      writer,
      {
        target: {
          source: 'slack',
          accountId: h.account,
          nativeConversationId: 'D1',
          parentId: null,
          recipients: [],
        },
        revision: 0,
        body: 'Durable native thread reply',
      },
      900,
    );
    const reader = openReadOnly(join(dir, 'brief.db'));
    try {
      const read = () => reader.transaction(() => listInboxDrafts(reader, { choice: all })).deferred();
      const before = read().rows.find((row) => row.excerpt === 'Durable native thread reply');
      expect(before?.to).toBe('U1');
      acceptSourceRetention(writer, ['slack'], 'keep', h.account);
      forgetSlackStore(writer, h.account);
      expect(writer.prepare('SELECT user_id FROM slack_accounts WHERE account_id=?').get(h.account)).toBeUndefined();
      const after = read().rows.find((row) => row.excerpt === 'Durable native thread reply');
      expect(after?.to).toBe(before?.to);
    } finally {
      reader.close();
    }
  } finally {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('opens every listed record in its own view, so a Sent or Drafts row always has a reader target', () => {
  gmail('g', ['SENT'], 500);
  gmail('gd', ['DRAFT'], 450);
  apple('a', 'imap://acct/Sent%20Messages', 400);
  apple('ad', 'imap://acct/%5BGmail%5D/Drafts', 350);
  outgoing('whatsapp', 'w', 300);
  outgoing('imessage', 'i', 200);
  for (const [view, read] of [
    ['sent', listInboxSent],
    ['drafts', listInboxDrafts],
  ] as const) {
    const rows = read(db, { choice: all }).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const target = resolveInboxConversationTarget(db, {
        scope: { ...inboxChoiceScope(all), view },
        recordId: row.recordId!,
        conversation: row.conversation!,
      });
      expect(target, `${view} ${row.id}`).toMatchObject({ qualifying: true, recordId: row.recordId });
    }
  }
});

it('leaves out records that are no longer held and Slack system messages', () => {
  gmail('g', ['SENT'], 500);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id='gmail:g'").run();
  const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  h.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_000),
      from: ME,
      to: [party('U1')],
      system: true,
    }),
  ]);
  expect(listInboxSent(db, { choice: all })).toEqual({ rows: [], total: 0, next: null });
});

it('names a chat missing from its catalog "Conversation unavailable", and lets any other fault through', () => {
  outgoing('whatsapp', 'w', 300);
  db.prepare('DELETE FROM whatsapp_chats').run();
  expect(listInboxSent(db, { choice: all }).rows.map((r) => r.to)).toEqual(['Conversation unavailable']);
  // A real SQLite fault in the label read is not a missing conversation.
  db.exec('ALTER TABLE whatsapp_chats RENAME TO whatsapp_chats_moved');
  expect(() => listInboxSent(db, { choice: all })).toThrow(/no such table: whatsapp_chats/);
});

const OUTLOOK = {
  inbox: { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true },
  sent: { id: 'f-sent', role: 'sentitems', name: 'Sent Items', held: true },
  drafts: { id: 'f-drafts', role: 'drafts', name: 'Drafts', held: true },
  deleted: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
} satisfies Record<string, OutlookMailFolderRef>;
const outlook = (
  key: string,
  folder: OutlookMailFolderRef,
  timestamp: number,
  conversation = 'conv-1',
  draft = false,
) =>
  seedRecord(db, 'outlook-mail', key, {
    folder,
    edit: (p) => {
      if (p.source === 'outlook-mail') {
        p.threadId = conversation;
        p.timestamp = timestamp;
        p.isDraft = draft;
        p.participants = [
          { role: 'sender', kind: 'email', value: 'me@example.test' },
          { role: 'to', kind: 'email', value: `${key}@example.test` },
        ];
      }
    },
  });

it.each(['apple-mail', 'outlook-mail'] as const)(
  'merges a verified %s provider draft while retaining same-subject successors',
  (source) => {
    const provider =
      source === 'apple-mail'
        ? apple('bound', 'imap://acct/Drafts', 200)
        : outlook('bound', OUTLOOK.drafts, 200, 'conv-1', true);
    if (source === 'apple-mail') apple('successor', 'imap://acct/Drafts', 250);
    else outlook('successor', OUTLOOK.drafts, 250, 'conv-1', true);
    expect(activateAccount(db, source, source, null, 'unavailable').account.id).toBe(provider.account_id);
    const generation = (
      db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(provider.account_id) as {
        generation: number;
      }
    ).generation;
    const fields = { to: 'ana@example.test', cc: '', bcc: '', subject: 'Subject', markdown: 'Held local words' };
    const prepared = createEmailDraft(db, {
      provider: source,
      accountId: provider.account_id,
      generation,
      kind: 'new',
      fields,
      now: 300,
    });
    const table = source === 'apple-mail' ? 'apple_mail_messages' : 'outlook_mail_messages';
    const native = db
      .prepare(
        `SELECT message_id,${source === 'apple-mail' ? 'mailbox_key' : 'folder_id'} folder FROM ${table} WHERE record_id=?`,
      )
      .get(provider.id) as { message_id: string; folder: string };
    const binding =
      source === 'apple-mail'
        ? {
            provider: source,
            accountId: provider.account_id,
            generation,
            storeEpoch: 'fixture-epoch',
            nativeAccountId: 'native-account',
            mailboxId: native.folder,
            messageId: native.message_id,
          }
        : { provider: source, accountId: provider.account_id, generation, messageId: native.message_id };
    const snapshot: ProviderDraftSnapshot = {
      binding,
      revision: { provider: source, token: 'r1', semanticFingerprint: 'a'.repeat(64) },
      message: {
        from: 'me@example.test',
        to: ['ana@example.test'],
        cc: [],
        bcc: [],
        subject: 'Subject',
        html: '<p>Held local words</p>',
        text: 'Held local words',
        semanticFingerprint: 'a'.repeat(64),
        files: [],
        thread: null,
      },
    };
    recordProviderRevision(db, {
      draftId: prepared.id,
      operationId: 'save',
      localRevision: 1,
      snapshot,
      stage: 'committed',
      now: 301,
    });
    const page = listInboxDrafts(db, { choice: { kind: 'source', source, accountId: provider.account_id }, limit: 1 });
    expect(page.total).toBe(2);
    expect(
      walk((cursor) =>
        listInboxDrafts(db, {
          choice: { kind: 'source', source, accountId: provider.account_id },
          limit: 1,
          ...(cursor ? { cursor } : {}),
        }),
      ),
    ).toEqual([`email-draft:${prepared.id}`, `record:${source}:successor`]);
    expect(page.rows[0]?.excerpt).toBe('Held local words');
  },
);
// Value: protects=Outlook Mail drafts in a held folder list under Drafts and Sent Items messages under Sent, each opening
// its conversation with that message selected, and neither appears under Messaging only or from a folder Brief does not
// hold; fails_when=recordStreams returns no Outlook stream, drops the held test or names the wrong recipients; why_new=add-microsoft-outlook-mail 7.2; seam=none
it('lists Outlook drafts and Sent Items messages, opens each in its conversation, and leaves Messaging only alone', () => {
  outlook('received', OUTLOOK.inbox, 100);
  const sent = outlook('sent', OUTLOOK.sent, 200);
  const draft = outlook('draft', OUTLOOK.drafts, 300, 'conv-1', true);
  outlook('binned', OUTLOOK.deleted, 400, 'conv-2', true);
  const email: InboxSourceChoice = { kind: 'group', group: 'email' };
  const drafts = listInboxDrafts(db, { choice: email });
  expect(drafts.rows.map((r) => [r.recordId, r.kind, r.source, r.to])).toEqual([
    [draft.id, 'mail-draft', 'outlook-mail', 'draft@example.test'],
  ]);
  expect(drafts.total).toBe(1);
  const sentPage = listInboxSent(db, { choice: email });
  expect(sentPage.rows.map((r) => [r.recordId, r.kind, r.to])).toEqual([[sent.id, 'sent', 'sent@example.test']]);
  expect(sentPage.total).toBe(1);
  const account = visibleInboxAccounts(db).find((a) => a.source === 'outlook-mail')!;
  expect(inboxOutboxCounts(db, account)).toEqual({ drafts: 1, sent: 1 });
  // Opening a row selects that message within its conversation.
  for (const [view, row] of [
    ['sent', sentPage.rows[0]!],
    ['drafts', drafts.rows[0]!],
  ] as const) {
    expect(row.conversation).toEqual({
      source: 'outlook-mail',
      accountId: sent.account_id,
      identity: { kind: 'native', id: 'conv-1' },
    });
    expect(
      resolveInboxConversationTarget(db, {
        scope: { ...inboxChoiceScope(email), view },
        recordId: row.recordId!,
        conversation: row.conversation!,
      }),
    ).toMatchObject({ qualifying: true, recordId: row.recordId });
  }
  const messaging: InboxSourceChoice = { kind: 'group', group: 'messaging' };
  expect(listInboxDrafts(db, { choice: messaging }).rows).toEqual([]);
  expect(listInboxSent(db, { choice: messaging }).rows).toEqual([]);
});

// Value: protects=the Sent rule is spliced into SQL, so only a plain identifier may name its alias; fails_when=an
// alias with SQL text reaches a statement; seam=sentWhereSql.
it('refuses an alias that is not a plain SQL identifier', () => {
  for (const alias of ['', '1m', 'M', 'm.x', 'm;DROP', 'm x', "m'"])
    for (const source of ['gmail', 'slack'] as const) expect(() => sentWhereSql(source, alias)).toThrow();
  for (const alias of ['m', 's', '_sent', 's2']) expect(() => sentWhereSql('gmail', alias)).not.toThrow();
});
it('gives one Sent rule per source as SQL text for any alias', () => {
  expect(sentWhereSql('gmail', 'x')).toBe('x.provider_sent=1');
  expect(sentWhereSql('outlook-mail', 'x')).toBe('x.provider_sent=1 AND x.held=1');
  expect(sentWhereSql('apple-mail', 'x')).toBe('x.mailbox_key IN (SELECT value FROM json_each(@attentionMailSent))');
  for (const source of ['imessage', 'whatsapp', 'slack'] as const) {
    expect(CHAT_ADAPTERS[source].outgoingWhere.startsWith('m.')).toBe(true);
    expect(sentWhereSql(source, 'x')).toBe(CHAT_ADAPTERS[source].outgoingWhere.replace(/\bm\./g, 'x.'));
    expect(sentWhereSql(source, 'm')).toBe(CHAT_ADAPTERS[source].outgoingWhere);
  }
});

it('lists in the Sent tab exactly the held records that sentWhereSql matches', () => {
  gmail('g', ['SENT'], 500);
  gmail('g-in', ['INBOX'], 900);
  apple('a', 'imap://acct/Sent%20Messages', 400);
  apple('a-in', 'imap://acct/INBOX', 800);
  outlook('o', OUTLOOK.sent, 450);
  outlook('o-in', OUTLOOK.inbox, 850);
  outlook('o-gone', OUTLOOK.deleted, 460);
  outgoing('whatsapp', 'w', 300);
  outgoing('imessage', 'i', 200);
  seedRecord(db, 'imessage', 'i-in', {
    edit: (p) => {
      if (p.source === 'imessage') p.timestamp = 700;
    },
  });
  const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1_790_000_000, 1), from: ME, to: [party('U1')] }),
  ]);
  h.send([slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1_790_000_000, 2), from: party('U1') })]);
  const rows = listInboxSent(db, { choice: all }).rows;
  // The same records as before sentWhereSql: one sent record per source, nothing incoming, deleted or unheld.
  expect(rows.map((r) => r.source).sort()).toEqual(
    ['apple-mail', 'gmail', 'imessage', 'outlook-mail', 'slack', 'whatsapp'].sort(),
  );
  expect(rows.filter((r) => r.source !== 'slack').map((r) => r.recordId)).toEqual(
    expect.arrayContaining(['apple-mail:a', 'gmail:g', 'imessage:i', 'outlook-mail:o', 'whatsapp:w']),
  );
  const listed = rows.map((r) => r.recordId!).sort();
  const matched = visibleInboxAccounts(db)
    .flatMap((account) => {
      const params =
        account.source === 'apple-mail'
          ? { attentionMailSent: JSON.stringify(appleMailRoleMailboxKeys(db, 'sent', [account.id])) }
          : {};
      return (
        db
          .prepare(
            `SELECT m.record_id id FROM ${INBOX_TABLE[account.source]} m WHERE m.account_id=@account
            AND ${sentWhereSql(account.source, 'm')} AND ${inboxHeldWhere(account.source)}`,
          )
          .all({ ...params, account: account.id }) as { id: string }[]
      ).map((r) => r.id);
    })
    .sort();
  expect(matched).toEqual(listed);
});
