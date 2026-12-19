import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { readChatHistory, listChatConversations } from './chatConversations';
import { slackHarness, catalogEntry, party, slackMessage } from '../testing/slack';
import { imessageDiscussionRoot } from './chatImessage';
import { setSourceEnabled } from '../source/sourceAccounts';
import { activateSlack } from '../slack/slackAccounts';
import { upsertSlackCatalog } from '../slack/slackConversations';
import { slackRepository } from '../slack/slack';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { putSourceRecord } from '../source/sourceRecords';
import { commitTeamsPage, teamsTestMessage } from '../testing/teams';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('exposes only the acquired native service for a Messages send preview', () => {
  const record = seedRecord(db, 'imessage', 'service');
  const conversation = { source: 'imessage' as const, accountId: record.account_id, nativeConversationId: 'chat' };
  db.prepare("UPDATE imessage_chats SET service='SMS' WHERE account_id=? AND chat_guid='chat'").run(record.account_id);
  expect(readChatHistory(db, { conversation }).conversation.imessageService).toBe('sms');
  db.prepare("UPDATE imessage_chats SET service='unknown' WHERE account_id=? AND chat_guid='chat'").run(
    record.account_id,
  );
  expect(readChatHistory(db, { conversation }).conversation.imessageService).toBeNull();
});
it('pages tied timestamps without gaps and resolves bounded older deep links; refuses cross-conversation cursors', () => {
  let account = '';
  for (let i = 0; i < 112; i++)
    account = seedRecord(db, 'imessage', String(i).padStart(3, '0'), {
      edit: (p) => {
        p.timestamp = 1000;
      },
    }).account_id;
  const conversation = { source: 'imessage' as const, accountId: account, nativeConversationId: 'chat' };
  const newest = readChatHistory(db, { conversation });
  expect(newest.messages).toHaveLength(50);
  expect(newest.total).toBe(112);
  expect(newest.newerCursor).toBeNull();
  const older = readChatHistory(db, { conversation, cursor: newest.olderCursor! });
  expect(older.messages).toHaveLength(50);
  expect(new Set([...newest.messages, ...older.messages].map((m) => m.id)).size).toBe(100);
  const deep = readChatHistory(db, { conversation, aroundId: 'imessage:055' });
  expect(deep.messages).toHaveLength(50);
  expect(deep.messages.some((m) => m.id === 'imessage:055')).toBe(true);
  expect(deep.olderCursor).not.toBeNull();
  expect(deep.newerCursor).not.toBeNull();
  const other = seedRecord(db, 'imessage', 'elsewhere', {
    edit: (p) => {
      if (p.source === 'imessage') p.chatKey = 'other';
    },
  });
  expect(() =>
    readChatHistory(db, {
      conversation: { ...conversation, nativeConversationId: 'other' },
      cursor: newest.olderCursor!,
    }),
  ).toThrow('invalid-chat-cursor');
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(other.account_id);
  expect(listChatConversations(db, { scope: { sources: ['imessage'], accountIds: [] } }).items).toEqual([]);
  expect(() => readChatHistory(db, { conversation })).toThrow('chat-account-removing');
});
it('loads later windows from an older deep link without repeating or skipping tied native order', () => {
  let account = '';
  for (let i = 0; i < 112; i++)
    account = seedRecord(db, 'imessage', String(i).padStart(3, '0'), {
      edit: (p) => {
        p.timestamp = 1000;
      },
    }).account_id;
  const conversation = { source: 'imessage' as const, accountId: account, nativeConversationId: 'chat' };
  const around = readChatHistory(db, { conversation, aroundId: 'imessage:020' });
  expect(around.newerCursor).not.toBeNull();
  const seen = around.messages.map((message) => message.id);
  let cursor = around.newerCursor;
  while (cursor) {
    const page = readChatHistory(db, { conversation, cursor, direction: 'newer' });
    expect(page.messages.length).toBeGreaterThan(0);
    seen.push(...page.messages.map((message) => message.id));
    cursor = page.newerCursor;
  }
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen).toEqual(
    Array.from(
      { length: 112 - Number(around.messages[0]!.nativeId) },
      (_, index) => `imessage:${String(Number(around.messages[0]!.nativeId) + index).padStart(3, '0')}`,
    ),
  );
});
it('keeps exact Slack timestamp order and shows missing parents and one copy of held broadcast replies', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000000.000009', from: party('U1') }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000005',
      from: party('U1'),
      threadTs: '1600000000.000001',
      subtype: 'thread_broadcast',
    }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000006', from: party('U1'), threadTs: '1600000000.000001' }),
  ]);
  const conversation = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' };
  expect(readChatHistory(db, { conversation }).messages.map((m) => m.nativeId)).toEqual([
    '1700000000.000001',
    '1700000000.000005',
    '1700000000.000009',
  ]);
  const thread = readChatHistory(db, { conversation, parentId: '1600000000.000001' });
  expect(thread.messages).toHaveLength(2);
  expect(thread.parentImported).toBe(false);
  expect(thread.incompleteContext).toBe(true);
});
it('bounds catalog pages and keeps matching Slack channel IDs/names separate across workspaces, including retained/archived/unselected/refused history', () => {
  const h = slackHarness(
    Array.from({ length: 61 }, (_, i) =>
      catalogEntry(`C${i + 1}`, 'channel', { name: 'same-name', archived: i === 0 }),
    ),
    db,
  );
  const original = slackMessage({
    conversation: 'C1',
    name: 'same-name',
    ts: '1700000000.000001',
    from: party('U1'),
    body: 'Workspace one',
  });
  h.send([original]);
  const other = activateSlack(db, {
    teamId: 'T2',
    userId: 'U2',
    teamName: 'Second',
    teamUrl: 'https://second.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: 1,
  });
  upsertSlackCatalog(db, other.id, [catalogEntry('C1', 'channel', { name: 'same-name' })], 1);
  const payload = {
    ...original,
    teamId: 'T2',
    body: 'Workspace two',
    sender: { ...party('U1'), value: 'slack:T2:U1' },
    participants: [{ role: 'sender' as const, self: false, party: { ...party('U1'), value: 'slack:T2:U1' } }],
  };
  const record = {
    id: 'second-message',
    account_id: other.id,
    native_key: payload.nativeKey,
    kind: 'slack' as const,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live' as const,
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    slackRepository.write(db, record, { payload, normalized: normalizeContent(payload) });
  })();
  const scope = { sources: ['slack'] as Array<'slack'>, accountIds: [] },
    first = listChatConversations(db, { scope });
  expect(first.items).toHaveLength(50);
  expect(first.total).toBe(62);
  expect(listChatConversations(db, { scope, cursor: first.nextCursor! }).items).toHaveLength(12);
  expect(() =>
    listChatConversations(db, { scope: { ...scope, accountIds: [h.account] }, cursor: first.nextCursor! }),
  ).toThrow('invalid-chat-cursor');
  setSourceEnabled(db, h.account, false);
  db.prepare("UPDATE slack_conversations SET unavailable_at=10 WHERE account_id=? AND conversation_id='C1'").run(
    h.account,
  );
  const a = readChatHistory(db, {
    conversation: { source: 'slack', accountId: h.account, nativeConversationId: 'C1' },
  });
  const b = readChatHistory(db, { conversation: { source: 'slack', accountId: other.id, nativeConversationId: 'C1' } });
  expect(a.messages[0]?.bodyMd).toBe('Workspace one');
  expect(b.messages[0]?.bodyMd).toBe('Workspace two');
  expect(a.conversation).toMatchObject({ enabled: false, archived: true, selected: false, unavailable: true });
  expect(a.conversation.coverage?.phase).toBe('importing');
});
it('assembles native iMessage descendants and stops cycles/missing roots; WhatsApp has quotes, not discussion histories', () => {
  const record = seedRecord(db, 'imessage', 'root');
  seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  seedRecord(db, 'imessage', 'nested', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'reply';
    },
  });
  const conversation = { source: 'imessage' as const, accountId: record.account_id, nativeConversationId: 'chat' };
  expect(readChatHistory(db, { conversation, parentId: 'nested' }).messages).toHaveLength(3);
  db.prepare("UPDATE imessage_messages SET reply_to_guid='nested' WHERE guid='root'").run();
  expect(imessageDiscussionRoot(db, conversation, 'nested').incomplete).toBe(true);
  db.prepare("UPDATE imessage_messages SET reply_to_guid='absent' WHERE guid='root'").run();
  expect(readChatHistory(db, { conversation, parentId: 'nested' }).parentImported).toBe(false);
  const w = seedRecord(db, 'whatsapp', 'w');
  expect(() =>
    readChatHistory(db, {
      conversation: { source: 'whatsapp', accountId: w.account_id, nativeConversationId: '14155552671@s.whatsapp.net' },
      parentId: 'w',
    }),
  ).toThrow('chat-discussion-unsupported');
});
it('reader returns albumKey', () => {
  const member = seedRecord(db, 'whatsapp', 'member', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.album = { key: '3A00000000000000AAAA' };
        p.hdOf = { key: '3A00000000000000BBB1' };
      }
    },
  });
  seedRecord(db, 'whatsapp', 'single');
  const conversation = {
    source: 'whatsapp' as const,
    accountId: member.account_id,
    nativeConversationId: '14155552671@s.whatsapp.net',
  };
  const details = readChatHistory(db, { conversation }).messages.map((m) =>
    m.detail?.source === 'whatsapp' ? [m.nativeId, m.detail.albumKey, m.detail.hdOfKey] : null,
  );
  expect(details).toEqual(
    expect.arrayContaining([
      ['member', '3A00000000000000AAAA', '3A00000000000000BBB1'],
      ['single', null, null],
    ]),
  );
});
it('keeps quote identity, edits, reactions, service, attachments and deletion evidence source-specific, and abbreviates huge bodies', () => {
  const w = seedRecord(db, 'whatsapp', 'parent');
  seedRecord(db, 'whatsapp', 'reply', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.quotedMessageId = 'parent';
        p.forwarded = true;
        p.editedAt = 123;
      }
    },
  });
  const conversation = {
    source: 'whatsapp' as const,
    accountId: w.account_id,
    nativeConversationId: '14155552671@s.whatsapp.net',
  };
  let history = readChatHistory(db, { conversation });
  const reply = history.messages.find((m) => m.nativeId === 'reply')!.detail;
  expect(reply?.source === 'whatsapp' && reply.quoted?.preview).toBeTruthy();
  // The quoted sender's recorded number, for the no-Contact card (messaging-polish D1).
  expect(reply?.source === 'whatsapp' && reply.quoted?.senderAddress).toBe('+14155552671');
  expect(reply?.bodyFormat).toBe('text');
  expect(reply?.source === 'whatsapp' && [reply.forwarded, reply.editedAt]).toEqual([true, 123]);
  seedRecord(db, 'whatsapp', 'parent', {
    revision: 2,
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.deleted = { at: 200, reason: 'sender-deleted' };
      }
    },
  });
  history = readChatHistory(db, { conversation });
  const deleted = history.messages.find((m) => m.nativeId === 'parent')!;
  expect(deleted.bodyMd).toBeNull();
  expect(deleted.preview).toBe('');
  expect(
    deleted.detail?.source === 'whatsapp' && [
      deleted.detail.quoted,
      deleted.detail.attachments,
      deleted.detail.reactions,
    ],
  ).toEqual([null, [], []]);
  const quoted = history.messages.find((m) => m.nativeId === 'reply')!.detail;
  expect(quoted?.source === 'whatsapp' && quoted.quoted?.preview).toBeNull();
  const i = seedRecord(db, 'imessage', 'large', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.body = 'A'.repeat(3_000_000);
        p.service = 'SMS';
        p.chat.service = 'SMS';
      }
    },
  });
  const large = readChatHistory(db, {
    conversation: { source: 'imessage', accountId: i.account_id, nativeConversationId: 'chat' },
  });
  expect(large.messages[0]!.abbreviated).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThan(2 * 1024 * 1024);
  expect(large.messages[0]!.detail?.source === 'imessage' && large.messages[0]!.detail.chat?.service).toBe('SMS');
});
it('bounds long iMessage ancestry and retains missing-context evidence for an ancestor beyond the bound', () => {
  const r = seedRecord(db, 'imessage', 'root');
  for (let i = 0; i < 105; i++)
    seedRecord(db, 'imessage', `r${i}`, {
      edit: (p) => {
        if (p.source === 'imessage') p.replyToGuid = i ? `r${i - 1}` : 'root';
      },
    });
  const conversation = { source: 'imessage' as const, accountId: r.account_id, nativeConversationId: 'chat' };
  expect(imessageDiscussionRoot(db, conversation, 'r104').incomplete).toBe(true);
  expect(readChatHistory(db, { conversation, parentId: 'r104' }).incompleteContext).toBe(true);
});
it('ranks the fixed recent 15 across sources/accounts from live held messages, including groups and outgoing; channels page independently', async () => {
  const { listRecentChatDirects, conversationKey } = await import('./chatConversations');
  const scope = {
      sources: ['slack', 'whatsapp', 'imessage'] as Array<'slack' | 'whatsapp' | 'imessage'>,
      accountIds: [],
    },
    now = 1700000100000;
  const h = slackHarness(
    [
      ...Array.from({ length: 61 }, (_, i) => catalogEntry(`C${i}`, 'channel', { name: `channel-${i}` })),
      ...Array.from({ length: 60 }, (_, i) => catalogEntry(`D${i}`, 'im', { name: `a-${i}` })),
      catalogEntry('DSYSTEM', 'im'),
      catalogEntry('DEMPTY', 'im'),
    ],
    db,
  );
  h.send(
    Array.from({ length: 60 }, (_, i) =>
      slackMessage({
        conversation: `D${i}`,
        kind: 'im',
        ts: `1700000000.${String(i + 1).padStart(6, '0')}`,
        from: party('U1'),
      }),
    ),
  );
  h.send([
    slackMessage({ conversation: 'DSYSTEM', kind: 'im', ts: '1700000099.999999', from: party('U1'), system: true }),
    slackMessage({ conversation: 'C1', ts: '1700000099.999999', from: party('U1') }),
  ]);
  const im = seedRecord(db, 'imessage', 'newest', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.timestamp = 1700000001000;
        p.chatKey = 'z-newest';
        p.direction = 'outgoing';
      }
    },
  });
  const wa = seedRecord(db, 'whatsapp', 'group', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.timestamp = 1700000002000;
        p.chatKey = 'group@g.us';
        p.chat.kind = 'group';
        p.chat.name = 'Group';
      }
    },
  });
  const second = seedRecord(db, 'imessage', 'second', {
    accountKey: 'second',
    edit: (p) => {
      p.timestamp = 1700000003000;
    },
  });
  let recent = listRecentChatDirects(db, scope, now);
  expect(recent).toHaveLength(15);
  expect(recent.slice(0, 3).map((c) => c.accountId)).toEqual([second.account_id, wa.account_id, im.account_id]);
  expect(recent.slice(3).map((c) => c.nativeConversationId)).toEqual(
    Array.from({ length: 12 }, (_, i) => `D${59 - i}`),
  );
  expect(recent.some((c) => ['DSYSTEM', 'DEMPTY', 'C1'].includes(c.nativeConversationId))).toBe(false);
  const channels = listChatConversations(db, { scope, kinds: ['channel', 'private'] }, now);
  expect(channels.items).toHaveLength(50);
  expect(channels.total).toBe(61);
  expect(channels.items.every((c) => c.kind === 'channel')).toBe(true);
  expect(
    listChatConversations(db, { scope, kinds: ['private', 'channel'], cursor: channels.nextCursor! }, now).items,
  ).toHaveLength(11);
  expect(() => listChatConversations(db, { scope, kinds: ['direct'], cursor: channels.nextCursor! }, now)).toThrow(
    'invalid-chat-cursor',
  );
  expect(() => listChatConversations(db, { scope, cursor: channels.nextCursor! }, now)).toThrow('invalid-chat-cursor');
  expect(listChatConversations(db, { scope }, now).total).toBe(126);
  h.send([
    slackMessage({ conversation: 'D0', kind: 'im', ts: '1700000004.000001', from: party('U0ME'), to: [party('U1')] }),
  ]);
  recent = listRecentChatDirects(db, scope, now);
  expect(recent[0]?.nativeConversationId).toBe('D0');
  setSourceEnabled(db, h.account, false);
  expect(listRecentChatDirects(db, scope, now)[0]?.enabled).toBe(false);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(second.id);
  expect(listRecentChatDirects(db, scope, now).some((c) => c.accountId === second.account_id)).toBe(false);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(listRecentChatDirects(db, scope, now).map((c) => c.source)).toEqual(['whatsapp', 'imessage']);
  expect(listRecentChatDirects(db, { ...scope, accountIds: [wa.account_id] }, now).map(conversationKey)).toEqual([
    conversationKey(recent.find((c) => c.accountId === wa.account_id)!),
  ]);
});
it('breaks recent ties deterministically and seeks the existing native history index before at most 15 hydrations', async () => {
  const { listRecentChatDirects, conversationKey } = await import('./chatConversations');
  const now = 1700000010000;
  for (const id of ['b', 'a'])
    seedRecord(db, 'imessage', id, {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = 1700000000000;
          p.chatKey = id;
        }
      },
    });
  expect(
    listRecentChatDirects(db, { sources: ['imessage'], accountIds: [] }, now).map((c) => c.nativeConversationId),
  ).toEqual(['a', 'b']);
  const h = slackHarness([catalogEntry('D1', 'im'), catalogEntry('D2', 'im')], db);
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1') }),
    slackMessage({ conversation: 'D2', kind: 'im', ts: '1700000000.000002', from: party('U1') }),
  ]);
  expect(
    listRecentChatDirects(db, { sources: ['slack'], accountIds: [] }, now).map((c) => c.nativeConversationId),
  ).toEqual(['D2', 'D1']);
  // Inspect the production candidate query and count count/unread hydration calls.
  const { vi } = await import('vitest');
  const spy = vi.spyOn(db, 'prepare');
  listRecentChatDirects(db, { sources: ['slack'], accountIds: [] }, now);
  const sql = spy.mock.calls.map(([sql]) => sql);
  spy.mockRestore();
  const candidate = sql.find((sql) => sql.includes('newestOrder DESC'))!;
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${candidate}`).all(h.account, 'direct', 'group', 15) as Array<{
    detail: string;
  }>;
  expect(plan.filter((p) => p.detail.includes('SEARCH m')).every((p) => p.detail.includes('slack_chat_history'))).toBe(
    true,
  );
  expect(sql.filter((sql) => sql.includes('count(*) count,max(m.timestamp)'))).toHaveLength(2);
  expect(listRecentChatDirects(db, { sources: [], accountIds: [] }, now).map(conversationKey)).toEqual([]);
});

it('limits each recent section globally before hydration, independently of favorites and alphabetical catalogs', () => {
  const h = slackHarness(
    Array.from({ length: 21 }, (_, i) => catalogEntry(`C${i}`, 'channel', { starred: i % 2 === 0 })),
    db,
  );
  h.send(
    Array.from({ length: 20 }, (_, i) =>
      slackMessage({ conversation: `C${i}`, ts: `1700000000.${String(i).padStart(6, '0')}`, from: party('U1') }),
    ),
  );
  const scope = { sources: ['slack' as const, 'imessage' as const], accountIds: [] };
  const recent = listChatConversations(db, { scope, kinds: ['channel', 'private'], order: 'recent' }, 1700000001000);
  expect(recent.items).toHaveLength(15);
  expect(recent.total).toBe(21);
  expect(recent.items[0]?.nativeConversationId).toBe('C19');
  expect(recent.items.some((r) => r.nativeConversationId === 'C20')).toBe(false);
  expect(listChatConversations(db, { scope, kinds: ['channel'], order: 'recent', limit: 1 }).items).toHaveLength(1);
  expect(listChatConversations(db, { scope, kinds: ['direct', 'group'], order: 'recent' }).items).toEqual([]);
});
it('ranks WhatsApp recents by live message evidence while retaining tombstones in history and the catalog', () => {
  const scope = { sources: ['whatsapp' as const], accountIds: [] },
    now = 1700000005000;
  const kept = seedRecord(db, 'whatsapp', 'kept', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.chatKey = 'kept@s.whatsapp.net';
        p.timestamp = 1700000001000;
      }
    },
  });
  seedRecord(db, 'whatsapp', 'older', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.chatKey = 'erased@s.whatsapp.net';
        p.timestamp = 1700000000000;
      }
    },
  });
  seedRecord(db, 'whatsapp', 'newer', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.chatKey = 'erased@s.whatsapp.net';
        p.timestamp = 1700000003000;
      }
    },
  });
  seedRecord(db, 'whatsapp', 'newer', {
    revision: 2,
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.chatKey = 'erased@s.whatsapp.net';
        p.timestamp = 1700000003000;
        p.deleted = { at: 1700000004000, reason: 'sender-deleted' };
      }
    },
  });
  seedRecord(db, 'whatsapp', 'only', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.chatKey = 'only-erased@s.whatsapp.net';
        p.timestamp = 1700000004000;
        p.deleted = { at: 1700000004500, reason: 'sender-deleted' };
      }
    },
  });
  const recent = listChatConversations(db, { scope, kinds: ['direct'], order: 'recent' }, now);
  expect(recent.items.map((item) => item.nativeConversationId)).toEqual([
    'kept@s.whatsapp.net',
    'erased@s.whatsapp.net',
  ]);
  expect(
    listChatConversations(db, { scope, kinds: ['direct'], order: 'alphabetical' }, now).items.map(
      (item) => item.nativeConversationId,
    ),
  ).toContain('only-erased@s.whatsapp.net');
  const history = readChatHistory(db, {
    conversation: { source: 'whatsapp', accountId: kept.account_id, nativeConversationId: 'erased@s.whatsapp.net' },
  });
  expect(history.messages.find((message) => message.nativeId === 'newer')?.deleted).toBe(true);
});
it('binds alphabetical cursors to canonical name/eligibility generations, with deterministic >50-row pages', () => {
  const h = slackHarness(
    Array.from({ length: 66 }, (_, i) =>
      catalogEntry(`C${i}`, 'channel', { name: `Name ${String(i).padStart(3, '0')}` }),
    ),
    db,
  );
  const scope = { sources: ['slack' as const], accountIds: [] },
    first = listChatConversations(db, { scope, order: 'alphabetical' }),
    second = listChatConversations(db, { scope, order: 'alphabetical', cursor: first.nextCursor! });
  expect(first.items).toHaveLength(50);
  expect(second.items).toHaveLength(16);
  expect(new Set([...first.items, ...second.items].map((r) => r.nativeConversationId)).size).toBe(66);
  db.prepare("UPDATE slack_conversations SET name='A renamed' WHERE account_id=? AND conversation_id='C65'").run(
    h.account,
  );
  expect(() => listChatConversations(db, { scope, order: 'alphabetical', cursor: first.nextCursor! })).toThrow(
    'chat-cursor-stale',
  );
  expect(listChatConversations(db, { scope, order: 'alphabetical' }).items[0]?.label).toBe('A renamed');
  expect(() =>
    listChatConversations(db, { scope, kinds: ['direct'], order: 'alphabetical', cursor: first.nextCursor! }),
  ).toThrow('invalid-chat-cursor');
});
it('keeps large alphabetical reads lightweight and hydrates only the bounded returned page', async () => {
  const h = slackHarness(
    Array.from({ length: 2200 }, (_, i) => catalogEntry(`C${i}`, 'channel', { name: `Name ${i}` })),
    db,
  );
  const { vi } = await import('vitest');
  const spy = vi.spyOn(db, 'prepare'),
    start = performance.now();
  const result = listChatConversations(db, { scope: { sources: ['slack'], accountIds: [h.account] }, limit: 50 });
  const elapsed = performance.now() - start;
  expect(result.items).toHaveLength(50);
  expect(spy.mock.calls.filter(([sql]) => sql.includes('count(*) count,max(m.timestamp)'))).toHaveLength(50);
  spy.mockRestore();
  expect(elapsed).toBeLessThan(1500);
  console.log(`Chat alphabetical catalog: 2200 descriptors, 50 hydrations, ${elapsed.toFixed(1)} ms`);
});

// unify-teams-shared-surfaces task 4.1: Teams is a chat source of the shared reads.
it('lists Teams and Slack conversations in one order, ranks recent across both, and maps Teams kinds', () => {
  const h = slackHarness(
    [catalogEntry('C1', 'channel', { name: 'beta' }), catalogEntry('C2', 'channel', { name: 'delta' })],
    db,
  );
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') }),
    slackMessage({ conversation: 'C2', ts: '1700000003.000001', from: party('U1') }),
  ]);
  const teams = commitTeamsPage(db, 'tenant:alex@example.org', {
    conversations: [
      { id: 'chat-a', kind: 'direct', name: 'Alpha' },
      { id: 'meet', kind: 'meeting', name: 'Charlie sync' },
      { id: 'secret', kind: 'channel', teamId: 't', name: 'Echo', private: true },
      { id: 'gone', kind: 'channel', teamId: 't', name: 'Foxtrot' },
    ],
    messages: [
      teamsTestMessage('chat-a', 'a1', 1700000002000),
      teamsTestMessage('meet', 'm1', 1700000001000),
      teamsTestMessage('secret', 's1', 1700000004000),
      teamsTestMessage('gone', 'g1', 1700000005000),
    ],
  });
  commitTeamsPage(db, 'tenant:alex@example.org', { conversations: [], messages: [], accessLost: ['gone'] });
  const scope = { sources: ['slack' as const, 'teams' as const], accountIds: [] };
  const first = listChatConversations(db, { scope, limit: 3 });
  expect(first.total).toBe(5);
  expect(first.items.map((c) => c.label)).toEqual(['Alpha', 'beta', 'Charlie sync']);
  const second = listChatConversations(db, { scope, limit: 3, cursor: first.nextCursor! });
  expect(second.items.map((c) => c.label)).toEqual(['delta', 'Echo']);
  expect(second.nextCursor).toBeNull();
  const meeting = first.items[2]!;
  expect(meeting).toMatchObject({ source: 'teams', accountId: teams, kind: 'group', meeting: true });
  expect(first.items[0]).toMatchObject({ kind: 'direct' });
  expect(first.items[0]).not.toHaveProperty('meeting');
  expect(second.items[1]).toMatchObject({ kind: 'private' });
  const recent = listChatConversations(db, { scope, order: 'recent' });
  expect(recent.items.map((c) => c.label)).toEqual(['Echo', 'delta', 'Alpha', 'Charlie sync', 'beta']);
  expect(recent.items.some((c) => c.nativeConversationId === 'gone')).toBe(false);
});
