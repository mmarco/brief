import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord, startChatUnreadAt } from '../rag/testing';
import {
  listInboxConversations,
  resolveInboxConversationTarget,
  inboxConversationKey,
  inboxConversationScopeKey,
  inboxScopeAccounts,
  inboxUnreadSnapshot,
  inboxConversationOfRecord,
  markConversationRead,
  inboxGroupCounts,
} from './inboxConversations';
import { inboxAccountCounts } from './inboxMembership';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { slackMessageKey } from '../../source/payloads/slack';
import { setRecordRead } from './recordReadState';
import { CHAT_UNREAD_SEED_MS } from './chatUnreadStarts';
import { recordAttention, setMessageAttention } from './inboxAttention';
import { readHeldEmailHistory } from './heldThreadHistory';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
import type { GmailAttachment } from '../../source/payloads/gmail';
import { setDefaultLevels } from '../contacts/contactGroups';
import type { InboxConversationPage, InboxConversationScope } from '../../shared/web/inboxConversations';
import { stepContactProjection } from '../contacts/contactProjection';
import { getContactForSourceCard } from '../contacts/contactRelations';
import { mergeContacts } from '../contacts/contactDecisions';
import { inboxFilterCounts } from './inboxFilterCounts';
import { setChatFavorite } from '../chat/chatLocalState';
import {
  ALWAYS_GROUP_RANK,
  addPriority,
  editPriorityText,
  removePriority,
  setPriorityMatchingOn,
  setPriorityToday,
} from './priorities';
import { writePriorityAnswers } from './priorityAnswers';
import { setConversationAttention } from './attentionConversationRules';
import { setConversationDone, undoConversationDone } from './conversationDone';
import { markVisibleChatRecords } from '../chat/chatReadJobs';
import type { Priority } from '../../shared/web/types/priorities';
import { commitTeamsPage, teamsRecordId, teamsTestMessage } from '../testing/teams';
import { setMessageStar } from '../stars/messageStars';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 1);
});
afterEach(() => db.close());
const now = 1000;
const messages = (key: string, chatKey = 'chat', timestamp = 100, accountKey = 'imessage') =>
  seedRecord(db, 'imessage', key, {
    accountKey,
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = chatKey;
        p.timestamp = timestamp;
      }
    },
  });
it('groups native source conversations and isolates identical account/native identities', () => {
  for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack'] as const) {
    for (const key of ['first', 'second'])
      seedRecord(db, source, key, {
        edit: (p) => {
          if (p.source === 'gmail' || p.source === 'apple-mail') p.threadId = 'same';
          if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Inbox';
        },
      });
  }
  messages('other', 'chat', 100, 'other');
  const page = listInboxConversations(db, { limit: 50 }, now);
  expect(page.rows).toHaveLength(6);
  expect(page.messageCount).toBe(11);
  expect(new Set(page.rows.map((r) => r.key)).size).toBe(6);
  for (const row of page.rows) expect(row.key).toBe(inboxConversationKey(row.conversation));
});
it('groups before the limit and walks all 61 groups exactly once', () => {
  for (let i = 0; i < 110; i++) messages(`busy-${i}`, 'busy', 500 + i);
  for (let i = 0; i < 60; i++) messages(`other-${i}`, `chat-${i}`, 100 + i);
  const first = listInboxConversations(db, { limit: 50 }, now),
    second = listInboxConversations(db, { limit: 50, cursor: first.nextCursor! }, now);
  expect(first.rows).toHaveLength(50);
  expect(second.rows).toHaveLength(11);
  expect(second.nextCursor).toBeNull();
  expect(first.messageCount).toBe(170);
  expect(first.conversationCount).toBe(61);
  expect(new Set([...first.rows, ...second.rows].map((r) => r.key)).size).toBe(61);
  expect(first.rows[0]?.messageCount).toBe(110);
});
it('applies the date bounds to groups, targets, totals and cursors', () => {
  messages('out-of-range', 'old', 99);
  messages('same-thread-old', 'mixed', 99);
  const first = messages('at-start', 'mixed', 100);
  const second = messages('at-end-minus-one', 'recent', 199);
  messages('at-end', 'recent', 200);
  const dateBounds = { from: 100, before: 200 };
  const page = listInboxConversations(db, { dateBounds, limit: 1 }, now);
  expect(page).toMatchObject({
    conversationCount: 2,
    messageCount: 2,
    rows: [{ targetId: second.id, representative: { id: second.id }, messageCount: 1 }],
  });
  expect(page.nextCursor).not.toBeNull();
  expect(listInboxConversations(db, { dateBounds, limit: 1, cursor: page.nextCursor! }, now).rows[0]?.targetId).toBe(
    first.id,
  );
  expect(() => listInboxConversations(db, { limit: 1, cursor: page.nextCursor! }, now)).toThrow();
  expect(inboxGroupCounts(db, { dateBounds }, now)).toEqual([
    expect.objectContaining({ conversationCount: 2, messageCount: 2 }),
  ]);
});
it('previews outgoing context but selects and counts only the older incoming member', () => {
  const target = messages('attention', 'chat', 100);
  const context = seedRecord(db, 'imessage', 'sent', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.direction = 'outgoing';
        p.timestamp = 200;
        p.body = 'Latest context';
      }
    },
  });
  const page = listInboxConversations(db, { limit: 50, unread: true }, now),
    row = page.rows[0]!;
  expect(row.representative.id).toBe(context.id);
  expect(row.targetId).toBe(target.id);
  expect(row.unreadCount).toBe(1);
  expect(row.messageCount).toBe(1);
  const selection = resolveInboxConversationTarget(db, { scope: { unread: true }, recordId: target.id }, now)!;
  expect(selection.latestId).toBe(context.id);
  expect(selection.qualifying).toBe(true);
  expect(resolveInboxConversationTarget(db, { scope: {}, recordId: context.id }, now)).toBeNull();
  expect(
    resolveInboxConversationTarget(
      db,
      { scope: {}, recordId: context.id, context: true, conversation: row.conversation },
      now,
    )?.qualifying,
  ).toBe(false);
});
// Value: protects=a section's target carries its record's attention facts as the per-record rule gives them, so a
// row whose page cannot be re-read after a write shows the fact that decides now (prioritized-attention-by-turn fix
// round 3); a context target that does not qualify carries none; fails_when=the field is missing or differs from
// recordAttention; why_new=group 6 fix round 3
it('a target carries its record attention when it qualifies, and none for context', () => {
  const target = messages('waiting', 'chat', 100);
  const context = seedRecord(db, 'imessage', 'mine', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.direction = 'outgoing';
        p.timestamp = 50;
      }
    },
  });
  const expected = recordAttention(db, 'imessage', target.id, now);
  expect(expected).not.toBeNull();
  const bucket = expected!.bucket;
  // No Done mark here, so the record is in a section.
  if (bucket === 'done') throw new Error('unexpected done placement');
  const resolved = resolveInboxConversationTarget(
    db,
    { scope: { mode: 'prioritized', bucket }, recordId: target.id },
    now,
  )!;
  expect(resolved.qualifying).toBe(true);
  expect(resolved.attention).toEqual(expected);
  expect(resolved.attention?.deciding).toBeDefined();
  const row = listInboxConversations(db, { limit: 50 }, now).rows[0]!;
  const asContext = resolveInboxConversationTarget(
    db,
    { scope: {}, recordId: context.id, context: true, conversation: row.conversation },
    now,
  )!;
  expect(asContext.qualifying).toBe(false);
  expect(asContext.attention).toBeNull();
});
// Value: protects=only a Prioritized target reads attention facts (Standard and Starred never use them), and a kept
// row whose old target left the section carries the facts of the newest message that still qualifies there, never a
// stale reason; fails_when=Standard returns facts, or a kept row returns null or the old target's facts;
// why_new=final branch review M1/M2 (prioritized-attention-by-turn)
it('a Standard target carries no attention, and a kept Prioritized row carries its newest qualifying message', () => {
  const older = messages('older', 'chat', 100);
  const newer = messages('newer', 'chat', 200);
  const standard = resolveInboxConversationTarget(db, { scope: {}, recordId: newer.id }, now)!;
  expect(standard.qualifying).toBe(true);
  expect(standard.attention).toBeNull();
  const bucket = recordAttention(db, 'imessage', newer.id, now)!.bucket;
  if (bucket === 'done') throw new Error('unexpected done placement');
  const conversation = inboxConversationOfRecord(db, newer.id)!;
  // The older target becomes the user's own message, so it leaves the section; the newer one stays there.
  db.prepare("UPDATE imessage_messages SET direction='outgoing' WHERE record_id=?").run(older.id);
  const kept = resolveInboxConversationTarget(
    db,
    { scope: { mode: 'prioritized', bucket }, recordId: older.id, conversation, context: true },
    now,
  )!;
  expect(kept.qualifying).toBe(false);
  expect(kept.attention).toEqual(recordAttention(db, 'imessage', newer.id, now));
  expect(kept.attention?.bucket).toBe(bucket);
});
// Value: protects=a group reports whether its target (the newest qualifying message) is unread by the same rule as its unread count, so choosing a group whose target is read but an older message is not writes nothing and draws nothing; fails_when=targetUnread is derived from unreadCount, misses a local read choice, or disagrees with the count's rule; why_new=final review finding 3 (speed-inbox-and-unread); seam=none
it('reports a read target beside an older unread message by the unread count rule', () => {
  const mail = (key: string, timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'thread';
          p.timestamp = timestamp;
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
  mail('older', 100);
  const newest = mail('newest', 200);
  messages('chat-older', 'chat', 100);
  const chatNewest = messages('chat-newest', 'chat', 200);
  const single = seedRecord(db, 'gmail', 'single', {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
    },
  });
  const before = listInboxConversations(db, { limit: 50 }, now).rows;
  expect(before.map((row) => row.targetUnread)).toEqual(before.map(() => true));
  setRecordRead(db, newest.id, true, now);
  setRecordRead(db, chatNewest.id, true, now);
  const rows = listInboxConversations(db, { limit: 50 }, now).rows,
    of = (id: string) => rows.find((row) => row.targetId === id)!;
  expect([of(newest.id).targetUnread, of(newest.id).unreadCount]).toEqual([false, 1]);
  expect([of(chatNewest.id).targetUnread, of(chatNewest.id).unreadCount]).toEqual([false, 1]);
  expect([of(single.id).targetUnread, of(single.id).unreadCount]).toEqual([true, 1]);
  setRecordRead(db, single.id, true, now);
  expect(
    listInboxConversations(db, { limit: 50 }, now).rows.find((row) => row.targetId === single.id)?.targetUnread,
  ).toBe(false);
  // Under Unread every target qualifies as unread.
  const unread = listInboxConversations(db, { limit: 50, unread: true }, now).rows;
  expect(unread.length).toBeGreaterThan(0);
  expect(unread.every((row) => row.targetUnread)).toBe(true);
});
it('previews the waiting target and reports its own read state in Prioritized All and Unread', () => {
  const older = messages('waiting-older', 'waiting-chat', 100);
  const newer = messages('waiting-newer', 'waiting-chat', 200);
  setConversationAttention(db, inboxConversationOfRecord(db, older.id)!, 'always', now);
  setRecordRead(db, newer.id, true, now);
  const all = listInboxConversations(db, { mode: 'prioritized', bucket: 'attention', limit: 50 }, now);
  expect(all.rows).toMatchObject([
    {
      priorityGroup: { id: 'always' },
      representative: { id: newer.id },
      targetId: newer.id,
      targetUnread: false,
      messageCount: 2,
      unreadCount: 1,
    },
  ]);
  const unread = listInboxConversations(db, { mode: 'prioritized', bucket: 'attention', unread: true, limit: 50 }, now);
  expect(unread.rows).toMatchObject([
    {
      priorityGroup: { id: 'always' },
      representative: { id: older.id },
      targetId: older.id,
      targetUnread: true,
      messageCount: 1,
      unreadCount: 1,
    },
  ]);
});
it('keeps matching-subject mail without native identity as singletons', () => {
  seedRecord(db, 'gmail', 'one');
  seedRecord(db, 'gmail', 'two');
  const page = listInboxConversations(db, { limit: 50 }, now);
  expect(page.rows).toHaveLength(2);
  expect(page.rows.every((r) => r.conversation.identity.kind === 'record')).toBe(true);
});
it('keeps a just-read pivot and finds other unread targets without advancing it', () => {
  const older = messages('older', 'chat', 100),
    selected = messages('selected', 'chat', 200),
    newer = messages('newer', 'chat', 300);
  setRecordRead(db, selected.id, true, now);
  const target = resolveInboxConversationTarget(db, { scope: { unread: true }, recordId: selected.id }, now)!;
  expect(target.recordId).toBe(selected.id);
  expect(target.previousId).toBe(older.id);
  expect(target.nextId).toBe(newer.id);
  expect(target.messageCount).toBe(2);
});
it('refuses cross-scope cursors and distinguishes stale representative generations', () => {
  for (let i = 0; i < 3; i++) messages(`r-${i}`, `chat-${i}`, 100 + i);
  const page = listInboxConversations(db, { limit: 1 }, now);
  expect(() => listInboxConversations(db, { source: 'imessage', limit: 1, cursor: page.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  messages('arrival', 'chat-0', 400);
  expect(() => listInboxConversations(db, { limit: 1, cursor: page.nextCursor! }, now)).toThrow(
    'inbox-conversations-changed',
  );
});
it('retains disconnected facts and hides deleting accounts and stale targets', () => {
  const record = messages('r');
  db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(record.account_id);
  expect(listInboxConversations(db, { limit: 50 }, now).rows).toHaveLength(1);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
  expect(listInboxConversations(db, { limit: 50 }, now).rows).toHaveLength(0);
  expect(resolveInboxConversationTarget(db, { scope: {}, recordId: record.id }, now)).toBeNull();
});
it('orders Slack representatives by exact native subsecond timestamp and excludes systems', () => {
  for (const [key, conversation, ts, system] of [
    ['early', 'D1', '1710000000.000001', false],
    ['late', 'D2', '1710000000.000002', false],
    ['system', 'D1', '1710000001.000001', true],
  ] as const)
    seedRecord(db, 'slack', key, {
      edit: (p) => {
        if (p.source === 'slack' && p.type === 'message') {
          p.conversationId = conversation;
          p.ts = ts;
          p.nativeKey = `message:${conversation}:${ts}`;
          p.timestamp = 1710000000000;
          p.system = system;
        }
      },
    });
  const page = listInboxConversations(db, { limit: 1 }, now);
  expect(page.rows[0]?.representative.id).toBe('slack:late');
  expect(listInboxConversations(db, { limit: 50, cursor: page.nextCursor! }, now).rows[0]?.representative.id).toBe(
    'slack:early',
  );
});

it('groups mixed attention and muted members independently without altering Standard', () => {
  const ordinary = seedRecord(db, 'slack', 'ordinary');
  setConversationAttention(db, inboxConversationOfRecord(db, ordinary.id)!, 'always', now);
  seedRecord(db, 'slack', 'mention', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') p.mentionsSelf = true;
    },
  });
  setMessageAttention(db, 'mentions', 'slack', 'never');
  const attention = listInboxConversations(db, { limit: 50, mode: 'prioritized', bucket: 'attention' }, now);
  const muted = listInboxConversations(db, { limit: 50, mode: 'prioritized', bucket: 'muted' }, now);
  expect(attention.rows).toHaveLength(1);
  expect(muted.rows).toHaveLength(1);
  expect(attention.rows[0]?.key).toBe(muted.rows[0]?.key);
  expect(attention.messageCount).toBe(1);
  expect(muted.messageCount).toBe(1);
  expect(attention.rows[0]?.targetId).toBe('slack:ordinary');
  expect(muted.rows[0]?.targetId).toBe('slack:mention');
  expect(listInboxConversations(db, { limit: 50 }, now).messageCount).toBe(2);
});
it('sorts undated mail after dated mail and rejects a mismatched stored group', () => {
  const undated = seedRecord(db, 'gmail', 'undated', {
    edit: (p) => {
      if (p.source === 'gmail') p.timestamp = null;
    },
  });
  const dated = seedRecord(db, 'gmail', 'dated');
  const page = listInboxConversations(db, { limit: 50 }, now);
  expect(page.rows.map((r) => r.representative.id)).toEqual([dated.id, undated.id]);
  expect(
    resolveInboxConversationTarget(
      db,
      { scope: {}, recordId: undated.id, conversation: page.rows[0]!.conversation, context: true },
      now,
    ),
  ).toBeNull();
});
it('revalidates a selected record against its account and live state even when native group IDs match', () => {
  const first = messages('first', 'same', 100, 'first-account');
  const foreign = messages('foreign', 'same', 200, 'foreign-account');
  const firstRef = listInboxConversations(db, { source: 'imessage', accountId: first.account_id, limit: 50 }, now)
    .rows[0]!.conversation;
  expect(
    resolveInboxConversationTarget(
      db,
      {
        scope: { source: 'imessage', accountId: first.account_id },
        recordId: foreign.id,
        conversation: firstRef,
        context: true,
      },
      now,
    ),
  ).toBeNull();
  expect(
    resolveInboxConversationTarget(
      db,
      { scope: { source: 'imessage', accountId: first.account_id }, recordId: first.id, conversation: firstRef },
      now,
    )?.recordId,
  ).toBe(first.id);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(first.id);
  expect(
    resolveInboxConversationTarget(
      db,
      {
        scope: { source: 'imessage', accountId: first.account_id },
        recordId: first.id,
        conversation: firstRef,
        context: true,
      },
      now,
    ),
  ).toBeNull();
});
it('invalidates an equal-total policy change and a native-key replacement', () => {
  for (const id of ['a', 'b']) {
    const r = messages(id, id.toUpperCase());
    setConversationAttention(db, inboxConversationOfRecord(db, r.id)!, 'always', now);
  }
  const first = listInboxConversations(db, { limit: 1, mode: 'prioritized' }, now);
  setMessageAttention(db, 'group', 'all', 'always');
  expect(() => listInboxConversations(db, { limit: 1, mode: 'prioritized', cursor: first.nextCursor! }, now)).toThrow(
    'inbox-conversations-changed',
  );
  const next = listInboxConversations(db, { limit: 1 }, now);
  db.prepare("UPDATE imessage_messages SET chat_guid='NEW' WHERE record_id='imessage:a'").run();
  expect(() => listInboxConversations(db, { limit: 1, cursor: next.nextCursor! }, now)).toThrow(
    'inbox-conversations-changed',
  );
});
it('finds exact neighbors in a long group without returning a target list', () => {
  for (let i = 0; i < 120; i++) messages(`long-${i}`, 'long', 100 + i);
  const result = resolveInboxConversationTarget(db, { scope: {}, recordId: 'imessage:long-60' }, now)!;
  expect(result.previousId).toBe('imessage:long-59');
  expect(result.nextId).toBe('imessage:long-61');
  expect(result.messageCount).toBe(120);
  expect(Object.keys(result)).not.toContain('targets');
});

// Value: protects=complete-uat-ws02 D5: grouped generations and unread state no longer move with time, and do move when an account's start does; fails_when=time leaks back into the generation, or the start is left out of it; why_new=durable unread replaces the aging window; seam=injected now
it('expires grouped unread state and changes generation without a commit', () => {
  for (const source of ['imessage', 'whatsapp'] as const) {
    const aging = seedRecord(db, source, 'aging', {
      edit: (p) => {
        if (p.source === source) {
          p.timestamp = 100;
          p.direction = 'incoming';
        }
      },
    });
    const before = listInboxConversations(db, { source, limit: 50 }, 100 + CHAT_UNREAD_SEED_MS);
    const after = listInboxConversations(db, { source, limit: 50 }, 101 + CHAT_UNREAD_SEED_MS + 30 * 86_400_000);
    expect(before.messageCount).toBe(1);
    expect(before.rows[0]?.unreadCount).toBe(source === 'imessage' ? 1 : 0);
    expect(after.rows[0]?.unreadCount).toBe(0);
    expect(after.generation).not.toBe(before.generation);
    expect(
      listInboxConversations(db, { source, unread: true, limit: 50 }, 101 + CHAT_UNREAD_SEED_MS + 30 * 86_400_000)
        .conversationCount,
    ).toBe(0);
    // A later start (not a production path: starts never move) is a committed change the generation follows.
    startChatUnreadAt(db, aging.account_id, 101);
    const moved = listInboxConversations(db, { source, limit: 50 }, 102);
    expect(moved.rows[0]?.unreadCount).toBe(0);
    expect(moved.generation).not.toBe(before.generation);
  }
});
it('lists only the group’s accounts and refuses a cursor from another group or view', () => {
  for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack'] as const)
    for (let i = 0; i < 30; i++)
      seedRecord(db, source, `${source}-${i}`, {
        edit: (p) => {
          if (p.source === 'gmail') p.labels = ['INBOX'];
          if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Inbox';
          if (p.source === 'imessage') p.chatKey = `chat-${i}`;
          p.timestamp = 1000 + i;
        },
      });
  const sources = (rows: { conversation: { source: string } }[]) =>
    [...new Set(rows.map((r) => r.conversation.source))].sort();
  const email = listInboxConversations(db, { limit: 50, group: 'email' }, now);
  expect(sources(email.rows)).toEqual(['apple-mail', 'gmail']);
  const messaging = listInboxConversations(db, { limit: 50, group: 'messaging' }, now);
  expect(sources(messaging.rows)).toEqual(expect.arrayContaining(['imessage']));
  expect(sources(messaging.rows).every((s) => ['imessage', 'whatsapp', 'slack'].includes(s))).toBe(true);
  expect(
    inboxScopeAccounts(db, { group: 'email' })
      .map((a) => a.source)
      .sort(),
  ).toEqual(['apple-mail', 'gmail']);
  const all = listInboxConversations(db, { limit: 50 }, now);
  expect(all.messageCount).toBe(email.messageCount + messaging.messageCount);
  expect(() => listInboxConversations(db, { limit: 50, group: 'messaging', cursor: all.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(inboxConversationScopeKey({ view: 'starred' })).not.toBe(inboxConversationScopeKey({}));
  expect(inboxConversationScopeKey({ group: 'email' })).not.toBe(inboxConversationScopeKey({}));
  expect(inboxConversationScopeKey({ view: 'all' })).toBe(inboxConversationScopeKey({}));
  expect(inboxConversationScopeKey({ view: 'unread', unread: true })).toBe(inboxConversationScopeKey({ unread: true }));
  expect(() => listInboxConversations(db, { limit: 50, group: 'email', source: 'gmail' } as never, now)).toThrow(
    'invalid-inbox-request',
  );
});
it('resolves Starred, Sent and Threads targets outside membership in their view only', () => {
  const starred = seedRecord(db, 'gmail', 'star', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = ['STARRED'];
        p.threadId = 'ts';
      }
    },
  });
  const sent = seedRecord(db, 'whatsapp', 'sent', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.direction = 'outgoing';
    },
  });
  const h = slackHarness([catalogEntry('C9', 'channel'), catalogEntry('C8', 'channel')], db);
  const root = '1700000000.000001',
    other = '1700000100.000001';
  h.send([
    // A relevant discussion (it mentions me): the feed lists it.
    slackMessage({
      conversation: 'C9',
      ts: root,
      threadTs: root,
      replyCount: 1,
      from: party('U1'),
      mentionsSelf: true,
    }),
    slackMessage({ conversation: 'C9', ts: '1700000001.000001', threadTs: root, from: party('U2') }),
    // A discussion nobody made relevant to me: no feed thread holds it.
    slackMessage({ conversation: 'C8', ts: other, threadTs: other, replyCount: 1, from: party('U1') }),
    slackMessage({ conversation: 'C8', ts: '1700000101.000001', threadTs: other, from: party('U2') }),
  ]);
  const reply = h.record(slackMessageKey('C9', '1700000001.000001'));
  const unrelated = h.record(slackMessageKey('C8', '1700000101.000001'));
  for (const [view, id] of [
    ['starred', starred.id],
    ['sent', sent.id],
    ['threads', reply.id],
  ] as const) {
    expect(resolveInboxConversationTarget(db, { scope: { view }, recordId: id }, now)?.qualifying).toBe(true);
    // The same link under All is unavailable in Inbox, as today.
    expect(resolveInboxConversationTarget(db, { scope: {}, recordId: id }, now)).toBeNull();
  }
  // Threads is the feed's eligibility: never WhatsApp or mail, never a discussion outside the feed.
  expect(resolveInboxConversationTarget(db, { scope: { view: 'threads' }, recordId: sent.id }, now)).toBeNull();
  expect(resolveInboxConversationTarget(db, { scope: { view: 'threads' }, recordId: starred.id }, now)).toBeNull();
  expect(resolveInboxConversationTarget(db, { scope: { view: 'threads' }, recordId: unrelated.id }, now)).toBeNull();
  // The Threads list holds exactly the feed thread's messages.
  const threads = listInboxConversations(db, { view: 'threads', limit: 50 }, now);
  expect(threads.messageCount).toBe(2);
  expect(threads.rows.map((r) => r.conversation.identity.id)).toEqual(['C9']);
});
it('Threads under iMessage is the followed discussions only', () => {
  const parent = seedRecord(db, 'imessage', 'p', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = 'chat';
        p.timestamp = 100;
      }
    },
  });
  const reply = seedRecord(db, 'imessage', 'r', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = 'chat';
        // The seeded guid is the record key, so the parent's guid is 'p'.
        p.replyToGuid = 'p';
        p.threadOriginatorGuid = 'p';
        p.timestamp = 200;
      }
    },
  });
  expect(resolveInboxConversationTarget(db, { scope: { view: 'threads' }, recordId: reply.id }, now)).toBeNull();
  const chat = db.prepare('SELECT chat_guid FROM imessage_messages WHERE record_id=?').pluck().get(parent.id) as string;
  db.prepare(
    "INSERT INTO chat_follow_overrides(account_id,source,conversation_id,parent_id,followed,updated_at) VALUES (?,'imessage',?,'p',1,0)",
  ).run(parent.account_id, chat);
  for (const id of [parent.id, reply.id])
    expect(resolveInboxConversationTarget(db, { scope: { view: 'threads' }, recordId: id }, now)?.qualifying).toBe(
      true,
    );
});
const unreadMail = (key: string, threadId = 'thread') =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = ['INBOX', 'UNREAD'];
        p.threadId = threadId;
      }
    },
  });
const seedUnread = (): string[] => {
  const unread = Array.from({ length: 7 }, (_, i) => unreadMail(`u${i}`, `t${i % 3}`).id);
  seedRecord(db, 'gmail', 'read', {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = ['INBOX'];
    },
  });
  for (let i = 0; i < 4; i++) unread.push(messages(`c${i}`, `chat-${i}`, now - 1000).id);
  return unread;
};
const snapshotAll = (first?: { next: string | null }): string[] => {
  const ids: string[] = [];
  let cursor = first ? (first.next ?? undefined) : undefined;
  if (first && !cursor) return ids;
  do {
    const page = inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 3, ...(cursor ? { cursor } : {}) }, now);
    expect(page.recordIds.length).toBeLessThanOrEqual(3);
    ids.push(...page.recordIds);
    cursor = page.next ?? undefined;
  } while (cursor);
  return ids;
};
it('snapshots exactly the Unread list’s messages under the choice, in bounded pages', () => {
  const unread = seedUnread();
  const ids = snapshotAll();
  expect(new Set(ids).size).toBe(ids.length);
  // Exactly the unread messages the Unread list counts: the same ids, not only the same number.
  expect([...ids].sort()).toEqual([...unread].sort());
  expect(ids.length).toBe(listInboxConversations(db, { limit: 50, unread: true }, now).messageCount);
  expect(ids.length).toBe(inboxAccountCounts(db, { unread: true }, now).reduce((n, c) => n + c.count, 0));
  // Ordered by (account id, record id), so a page boundary inside an account resumes after its last id.
  const order = ids.map((id) => [db.prepare('SELECT account_id FROM source_records WHERE id=?').pluck().get(id), id]);
  expect(order).toEqual([...order].sort((a, b) => (`${a[0]}\u0000${a[1]}` < `${b[0]}\u0000${b[1]}` ? -1 : 1)));
  // An account being deleted or disconnected contributes nothing.
  const gmailAccount = db.prepare("SELECT id FROM source_accounts WHERE source='gmail'").pluck().get() as string;
  const phase = db.prepare('SELECT phase FROM source_connections WHERE account_id=?').pluck().get(gmailAccount);
  for (const fenced of ['deleting', 'disconnecting']) {
    db.prepare('UPDATE source_connections SET phase=? WHERE account_id=?').run(fenced, gmailAccount);
    const left = inboxUnreadSnapshot(db, { choice: { kind: 'all' } }, now).recordIds;
    expect(left).toHaveLength(4);
    expect(left.some((id) => id.startsWith('gmail:'))).toBe(false);
  }
  db.prepare('UPDATE source_connections SET phase=? WHERE account_id=?').run(phase, gmailAccount);
  const email = inboxUnreadSnapshot(db, { choice: { kind: 'group', group: 'email' } }, now).recordIds;
  expect(email).toHaveLength(7);
  expect(email.every((id) => id.startsWith('gmail:'))).toBe(true);
  expect(
    inboxUnreadSnapshot(db, { choice: { kind: 'source', source: 'imessage', accountId: null } }, now).recordIds,
  ).toHaveLength(4);
  // A cursor is bound to its choice.
  const first = inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 3 }, now);
  expect(() =>
    inboxUnreadSnapshot(db, { choice: { kind: 'group', group: 'email' }, cursor: first.next!, limit: 3 }, now),
  ).toThrow('invalid-inbox-snapshot-cursor');
  expect(() => inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 501 }, now)).toThrow('invalid-inbox-request');
  expect(() => inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 0 }, now)).toThrow('invalid-inbox-request');
});
it('keeps the snapshot at its first page: a message arriving between pages is never in it', () => {
  const unread = seedUnread();
  const first = inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 3 }, now);
  // Page 1 ends inside the first account; each new key sorts after every seeded key ('z' > 'u', 'c'), so one new
  // message lands after the cursor in that account and the other in the later account.
  const arrived = [unreadMail('zz-new').id, messages('zz-new', 'chat-new', now - 1000).id];
  const ids = [...first.recordIds, ...snapshotAll(first)];
  expect(arrived.some((id) => ids.includes(id))).toBe(false);
  expect([...ids].sort()).toEqual([...unread].sort());
  // A fresh snapshot, taken after they arrived, holds them.
  expect(snapshotAll()).toEqual(expect.arrayContaining(arrived));
});
it('refuses a later page once its watermark row is gone, since rowids could then be reused', () => {
  seedUnread();
  const first = inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 3 }, now);
  db.prepare('DELETE FROM source_records WHERE rowid=(SELECT max(rowid) FROM source_records)').run();
  expect(() => inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 3, cursor: first.next! }, now)).toThrow(
    'inbox-snapshot-changed',
  );
});

const OUTLOOK_INBOX: OutlookMailFolderRef = { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true };
const OUTLOOK_SENT: OutlookMailFolderRef = { id: 'f-sent', role: 'sentitems', name: 'Sent Items', held: true };
const outlook = (
  key: string,
  conversation: string | null,
  timestamp: number,
  folder: OutlookMailFolderRef = OUTLOOK_INBOX,
  accountKey = 'outlook-mail',
) =>
  seedRecord(db, 'outlook-mail', key, {
    accountKey,
    folder,
    edit: (p) => {
      if (p.source === 'outlook-mail') {
        p.threadId = conversation;
        p.timestamp = timestamp;
      }
    },
  });
// Value: protects=an Outlook conversation is one Inbox group by its conversation id, and its reader history holds the user's reply in Sent Items as context; fails_when=Outlook groups by record, or history refuses or drops the Sent Items reply; why_new=add-microsoft-outlook-mail 7.1; seam=none
it('groups an Outlook conversation by its conversation id, with the Sent Items reply in its history', () => {
  const received = outlook('received', 'conv-plan', 100);
  const reply = outlook('reply', 'conv-plan', 200, OUTLOOK_SENT);
  const page = listInboxConversations(db, { limit: 50 }, now);
  expect(page.rows).toHaveLength(1);
  expect(page.messageCount).toBe(1);
  const row = page.rows[0]!;
  expect(row.conversation).toEqual({
    source: 'outlook-mail',
    accountId: received.account_id,
    identity: { kind: 'native', id: 'conv-plan' },
  });
  expect(row.targetId).toBe(received.id);
  expect(row.representative.id).toBe(reply.id);
  const conversation = inboxConversationOfRecord(db, received.id)!;
  const history = readHeldEmailHistory(db, { recordId: received.id, conversation }, { limit: 25 }, now);
  expect(history.total).toBe(2);
  expect(history.rows.map((r) => r.id)).toEqual([received.id, reply.id]);
});
// Value: protects=two Outlook accounts' identical conversation ids, and messages without one, never merge; fails_when=grouping drops the account or groups null conversation ids together; why_new=add-microsoft-outlook-mail 7.1; seam=none
it('keeps two Outlook accounts apart on one conversation id, and a message without one alone', () => {
  outlook('a1', 'conv-same', 100, OUTLOOK_INBOX, 'tenant:a@example.test');
  outlook('b1', 'conv-same', 110, OUTLOOK_INBOX, 'tenant:b@example.test');
  outlook('lone-1', null, 120);
  outlook('lone-2', null, 130);
  const page = listInboxConversations(db, { limit: 50 }, now);
  expect(page.rows).toHaveLength(4);
  expect(page.conversationCount).toBe(4);
  expect(new Set(page.rows.map((r) => r.key)).size).toBe(4);
  expect(page.rows.filter((r) => r.conversation.identity.kind === 'record')).toHaveLength(2);
  const shared = page.rows.filter((r) => r.conversation.identity.id === 'conv-same');
  expect(new Set(shared.map((r) => r.conversation.accountId)).size).toBe(2);
});
// Value: protects=a message in a folder Brief does not hold (a newer reply moved to Deleted Items) is never an Outlook
// conversation's representative nor counted in its reader history; fails_when=the representative or history read drops
// the held test; why_new=add-microsoft-outlook-mail 7.2 (7.1 review follow-up); seam=none
it('never shows an Outlook message from a folder Brief does not hold as the representative or in history', () => {
  const received = outlook('received', 'conv-held', 100);
  outlook('binned', 'conv-held', 300, { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false });
  const page = listInboxConversations(db, { limit: 50 }, now);
  expect(page.rows.map((r) => [r.conversation.identity.id, r.targetId, r.representative.id])).toEqual([
    ['conv-held', received.id, received.id],
  ]);
  const conversation = inboxConversationOfRecord(db, received.id)!;
  const history = readHeldEmailHistory(db, { recordId: received.id, conversation }, { limit: 25 }, now);
  expect(history.total).toBe(1);
  expect(history.rows.map((r) => r.id)).toEqual([received.id]);
});

// Value: protects=a row's Mark as read on a mail thread reads every unread qualifying message in Brief, and only those
// (inbox-filters "Inbox rows offer read actions on hover", "Mark a mail thread read from the row"); fails_when=only the
// target is marked, another thread is touched, a later message is marked, or a repeat bumps choice revisions;
// why_new=harmonize-inbox-view-controls D7, 5.1
it('marks every unread qualifying message of a mail thread read in Brief, and nothing else', () => {
  const mail = (key: string, thread: string, labels: string[], timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = thread;
          p.labels = labels;
          p.timestamp = timestamp;
        }
      },
    });
  const first = mail('a', 't', ['INBOX', 'UNREAD'], 100);
  mail('b', 't', ['INBOX', 'UNREAD'], 110);
  mail('c', 't', ['INBOX', 'UNREAD'], 120);
  mail('read', 't', ['INBOX'], 130);
  const other = mail('o', 'other', ['INBOX', 'UNREAD'], 140);
  const ref = inboxConversationOfRecord(db, first.id)!;
  const unreadOf = (key: string) =>
    listInboxConversations(db, { limit: 50 }, now).rows.find((row) => row.key === key)?.unreadCount;
  expect(markConversationRead(db, ref, now)).toEqual({ marked: 3 });
  expect(unreadOf(inboxConversationKey(ref))).toBe(0);
  expect(unreadOf(inboxConversationKey(inboxConversationOfRecord(db, other.id)!))).toBe(1);
  // A message that arrives after the action stays unread.
  mail('later', 't', ['INBOX', 'UNREAD'], 150);
  expect(unreadOf(inboxConversationKey(ref))).toBe(1);
  expect(markConversationRead(db, ref, now)).toEqual({ marked: 1 });
  // Nothing left to mark: no choice is written again.
  const revisions = () => db.prepare('SELECT sum(choice_revision) FROM record_read_state').pluck().get();
  const before = revisions();
  expect(markConversationRead(db, ref, now)).toEqual({ marked: 0 });
  expect(revisions()).toBe(before);
});

it('refuses a chat conversation: chats read through their Mark read job', () => {
  const chat = messages('chat-a');
  expect(() => markConversationRead(db, inboxConversationOfRecord(db, chat.id)!, now)).toThrow();
});

// Value: protects=Mark as read on a Starred row reads the starred conversation's unread messages even when they are
// archived (outside Inbox membership); fails_when=it qualifies by All's membership and saves nothing while the row is
// drawn read; why_new=final review Important 2 (harmonize-inbox-view-controls)
it('marks a Starred row read by the Starred view, including archived starred mail', () => {
  const archived = seedRecord(db, 'gmail', 'star', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 'starred-thread';
        p.labels = ['STARRED', 'UNREAD'];
      }
    },
  });
  const ref = inboxConversationOfRecord(db, archived.id)!;
  expect(markConversationRead(db, ref, now)).toEqual({ marked: 0 });
  expect(markConversationRead(db, ref, now, 'starred')).toEqual({ marked: 1 });
  expect(markConversationRead(db, ref, now, 'starred')).toEqual({ marked: 0 });
});

// ---- Sort (harmonize-inbox-view-controls D4) ----
const sortedMail = (key: string, thread: string, timestamp: number, unread: boolean, accountKey = 'gmail') =>
  seedRecord(db, 'gmail', key, {
    accountKey,
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = thread;
        p.timestamp = timestamp;
        p.labels = unread ? ['INBOX', 'UNREAD'] : ['INBOX'];
      }
    },
  });
/** Every page of a scope, with each page's totals. */
const everyPage = (scope: InboxConversationScope, limit: number) => {
  const pages: InboxConversationPage[] = [];
  let cursor: string | undefined;
  do {
    const page = listInboxConversations(db, { ...scope, limit, ...(cursor ? { cursor } : {}) }, now);
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 100);
  return { pages, rows: pages.flatMap((p) => p.rows) };
};

// Value: protects=a cursor carries its sort, so a page of another order is refused instead of continuing at the wrong
// place; fails_when=sort is not part of the scope key; why_new=6.1 (harmonize-inbox-view-controls); seam=none
it('refuses a Newest first cursor under Oldest first by the cross-scope path', () => {
  for (let i = 0; i < 30; i++) messages(`m-${i}`, `chat-${i}`, 100 + i);
  const first = listInboxConversations(db, { limit: 25 }, now);
  expect(first.nextCursor).not.toBeNull();
  expect(() => listInboxConversations(db, { limit: 25, sort: 'oldest', cursor: first.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  const oldest = listInboxConversations(db, { limit: 25, sort: 'oldest' }, now);
  expect(() => listInboxConversations(db, { limit: 25, sort: 'unread', cursor: oldest.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(inboxConversationScopeKey({ sort: 'newest' })).toBe(inboxConversationScopeKey({}));
  expect(inboxConversationScopeKey({ sort: 'oldest' })).not.toBe(inboxConversationScopeKey({}));
  expect(inboxConversationScopeKey({ sort: 'unread' })).not.toBe(inboxConversationScopeKey({ sort: 'oldest' }));
  // Unread first is on All only; Threads, Starred, Drafts and Sent have one order.
  expect(() => listInboxConversations(db, { limit: 25, unread: true, sort: 'unread' }, now)).toThrow(
    'invalid-inbox-request',
  );
  expect(() => listInboxConversations(db, { limit: 25, view: 'starred', sort: 'oldest' }, now)).toThrow(
    'invalid-inbox-request',
  );
});

// Value: protects=Oldest first pages every conversation once, oldest latest held message first, across accounts;
// fails_when=the order, the position test or the merge is not reversed, or the representative is not the newest held
// message; why_new=6.2 (harmonize-inbox-view-controls); seam=none
it('pages 60 conversations of 2 accounts oldest first, each once, by their latest held message', () => {
  const latest = new Map<string, number>();
  for (let i = 0; i < 30; i++) {
    // Chats of 2 messages: an older one at a time that would order them differently, then the latest.
    messages(`a-old-${i}`, `chat-a-${i}`, 10 + ((i * 7) % 30), 'imessage');
    messages(`a-new-${i}`, `chat-a-${i}`, 200 + i * 2, 'imessage');
    sortedMail(`b-${i}`, `thread-${i}`, 201 + i * 2, i % 2 === 0, 'second');
  }
  const newest = everyPage({}, 25);
  for (const row of newest.rows) latest.set(row.key, row.representative.timestamp ?? 0);
  const oldest = everyPage({ sort: 'oldest' }, 25);
  expect(oldest.pages.map((p) => p.rows.length)).toEqual([25, 25, 10]);
  const keys = oldest.rows.map((r) => r.key);
  expect(new Set(keys).size).toBe(60);
  expect(keys).toEqual(newest.rows.map((r) => r.key).reverse());
  const times = keys.map((k) => latest.get(k)!);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(oldest.rows).toEqual([...newest.rows].reverse());
  for (const page of oldest.pages) {
    expect(page.conversationCount).toBe(newest.pages[0]!.conversationCount);
    expect(page.messageCount).toBe(newest.pages[0]!.messageCount);
  }
});

// Value: protects=Unread first lists every conversation with an unread qualifying message before every one without,
// each part newest first, with Newest first's rows and totals, including when a page ends on the phase change;
// fails_when=the phases overlap, a part is not newest first, the cursor loses its phase, or the rows take Unread's
// counts; why_new=6.3 (harmonize-inbox-view-controls); seam=none
it('pages Unread first in 2 parts, each newest first, with every group once at any boundary', () => {
  // 5 unread and 6 read Gmail threads interleaved in time, a thread whose newest message is read but an older one is
  // unread, and chats of a second account, 1 of them read.
  for (let i = 0; i < 11; i++) sortedMail(`g-${i}`, `t-${i}`, 100 + i * 10, i % 2 === 0 && i < 10);
  sortedMail('mixed-old', 'mixed', 50, true);
  sortedMail('mixed-new', 'mixed', 400, false);
  messages('c-0', 'chat-0', 105);
  setRecordRead(db, messages('c-1', 'chat-1', 155).id, true, now);
  const newest = everyPage({}, 50).rows;
  const unreadPart = newest.filter((r) => r.unreadCount > 0),
    readPart = newest.filter((r) => r.unreadCount === 0);
  expect(unreadPart.length).toBe(7);
  expect(readPart.length).toBe(7);
  for (const limit of [1, 2, 6, 7, 8, 13, 14, 50]) {
    const sorted = everyPage({ sort: 'unread' }, limit);
    expect(sorted.rows, `limit ${limit}`).toEqual([...unreadPart, ...readPart]);
    for (const page of sorted.pages) {
      expect(page.conversationCount).toBe(14);
      expect(page.messageCount).toBe(15);
    }
  }
});

// ---- People (harmonize-inbox-view-controls D5) ----
const partyMail = (key: string, thread: string, timestamp: number, unread: boolean, sender: string) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.threadId = thread;
      p.timestamp = timestamp;
      p.labels = unread ? ['INBOX', 'UNREAD'] : ['INBOX'];
      Object.assign(p, {
        participants: [
          { role: 'sender', kind: 'email', value: sender },
          { role: 'to', kind: 'email', value: 'me@example.test' },
        ],
      });
    },
  });
/**
 * Ana: a card with her work address, merged with her Slack user (fixture U1ANA). She sent a read message in thread
 * t-ana, and Luis later sent an unread reply in it. Luis alone wrote t-luis. The WhatsApp chat is someone else's.
 */
async function anaInGmailAndSlack(): Promise<string> {
  seedRecord(db, 'apple-contacts', 'ana', {
    edit: (p) => {
      if (p.source !== 'apple-contacts') return;
      p.displayName = 'Ana Ribeiro';
      p.identifiers = [{ kind: 'email', label: 'work', value: 'ana@studio.test', normalizedValue: 'ana@studio.test' }];
    },
  });
  partyMail('from-ana', 't-ana', 100, false, 'ana@studio.test');
  partyMail('reply', 't-ana', 300, true, 'luis@studio.test');
  partyMail('luis', 't-luis', 200, true, 'luis@studio.test');
  seedRecord(db, 'slack', 'dm');
  seedRecord(db, 'whatsapp', 'chat');
  for (let n = 0; n < 30; n++) await stepContactProjection(db, 'US');
  const slackUser = db
    .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_value LIKE '%:U1ANA'")
    .pluck()
    .get() as string;
  return mergeContacts(db, getContactForSourceCard(db, 'apple-contacts:ana')!, slackUser, 5000);
}

// Value: protects=the People filter lists only the Contact's conversations under the source choice, and each listed
// row (counts, unread state, target, reader) equals its row without the filter, in every order and page;
// fails_when=the filter is a per-message condition (the thread would count only Ana's message and target it), the
// source choice is ignored, or a cursor drops the Contact; why_new=8.1 (harmonize-inbox-view-controls); seam=none
it('lists whole conversations of the chosen Contact under the source choice (People)', async () => {
  const ana = await anaInGmailAndSlack();
  const unfiltered = new Map(listInboxConversations(db, { limit: 50 }, now).rows.map((r) => [r.key, r]));
  const people = listInboxConversations(db, { limit: 50, contactId: ana }, now);
  expect(people.rows.map((r) => r.conversation.source).sort()).toEqual(['gmail', 'slack']);
  for (const row of people.rows) expect(row).toEqual(unfiltered.get(row.key));
  // Email only: the Gmail thread alone, whole: Luis's later unread reply is its target and counts.
  const email = listInboxConversations(db, { limit: 50, group: 'email', contactId: ana }, now);
  expect(email.rows.map((r) => r.conversation.identity.id)).toEqual(['t-ana']);
  expect(email.rows[0]).toMatchObject({ messageCount: 2, unreadCount: 1, targetId: 'gmail:reply', targetUnread: true });
  expect(email).toMatchObject({ conversationCount: 1, messageCount: 2 });
  // Unread with Ana chosen: the thread lists by the other person's unread message, with its full unread count.
  const unread = listInboxConversations(db, { limit: 50, unread: true, group: 'email', contactId: ana }, now);
  const unreadRows = listInboxConversations(db, { limit: 50, unread: true, group: 'email' }, now).rows;
  expect(unread.rows).toEqual(unreadRows.filter((r) => r.conversation.identity.id === 't-ana'));
  // The reader's target is the same as without the filter.
  const target = (scope: InboxConversationScope) =>
    resolveInboxConversationTarget(db, { scope, recordId: 'gmail:from-ana' }, now);
  expect(target({ group: 'email', contactId: ana })).toEqual({
    ...target({ group: 'email' }),
    scope: { group: 'email', contactId: ana },
  });
  // Sort and People combine, page by page.
  const keys = people.rows.map((r) => r.key);
  for (const sort of ['newest', 'oldest', 'unread'] as const)
    expect(everyPage({ sort, contactId: ana }, 1).rows, sort).toEqual(
      everyPage({ sort }, 50).rows.filter((r) => keys.includes(r.key)),
    );
  // Prioritized buckets take the filter too.
  const attention = listInboxConversations(db, { limit: 50, mode: 'prioritized', contactId: ana }, now);
  expect(attention.rows.every((r) => keys.includes(r.key))).toBe(true);
});

// Value: protects=a People Contact with no stored parties in the chosen source gives the empty state, not an error;
// a cursor is keyed by its Contact; the filter is refused outside All and Unread; fails_when=an empty set reaches SQL
// as a syntax error, contactId is not in the scope key, or the schema accepts an empty id; why_new=8.1 Review Focus;
// seam=none
it('gives an empty page for a Contact without parties in the source, and keys the cursor by Contact', async () => {
  const ana = await anaInGmailAndSlack();
  expect(listInboxConversations(db, { limit: 50, source: 'whatsapp', contactId: ana }, now)).toMatchObject({
    rows: [],
    conversationCount: 0,
    messageCount: 0,
    nextCursor: null,
  });
  expect(listInboxConversations(db, { limit: 50, contactId: 'no-such-contact' }, now).rows).toEqual([]);
  const first = listInboxConversations(db, { limit: 1, contactId: ana }, now);
  expect(first.nextCursor).not.toBeNull();
  expect(() => listInboxConversations(db, { limit: 1, contactId: 'other', cursor: first.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(() => listInboxConversations(db, { limit: 1, cursor: first.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(inboxConversationScopeKey({ contactId: ana })).not.toBe(inboxConversationScopeKey({}));
  expect(() => listInboxConversations(db, { limit: 1, contactId: '' }, now)).toThrow('invalid-inbox-request');
  expect(() => listInboxConversations(db, { limit: 1, view: 'starred', contactId: ana }, now)).toThrow(
    'invalid-inbox-request',
  );
});

// Value: protects=the list head counts follow the People filter while the sidebar counts do not; fails_when=
// inboxGroupCounts ignores contactId, or the sidebar counts take it; why_new=8.2 (harmonize-inbox-view-controls);
// seam=none
it('counts under the People filter and leaves the sidebar counts unchanged', async () => {
  const ana = await anaInGmailAndSlack();
  const sidebar = inboxFilterCounts(db, now);
  const counts = inboxGroupCounts(db, { group: 'email', contactId: ana }, now);
  expect(counts.reduce((n, c) => n + c.messageCount, 0)).toBe(2);
  expect(counts.reduce((n, c) => n + c.conversationCount, 0)).toBe(1);
  expect(inboxGroupCounts(db, { group: 'email' }, now).reduce((n, c) => n + c.messageCount, 0)).toBe(3);
  const people = listInboxConversations(db, { limit: 50, contactId: ana }, now);
  const all = inboxGroupCounts(db, { contactId: ana }, now);
  expect(all.reduce((n, c) => n + c.messageCount, 0)).toBe(people.messageCount);
  expect(all.reduce((n, c) => n + c.conversationCount, 0)).toBe(people.conversationCount);
  expect(inboxFilterCounts(db, now)).toEqual(sidebar);
  expect(sidebar.find((c) => c.source === 'gmail')?.all).toBe(3);
});

// ---- Attachments (harmonize-inbox-view-controls D6) ----
const pdfPart = (partKey: string, over: Partial<GmailAttachment> = {}): GmailAttachment => ({
  partKey,
  attachmentId: partKey,
  filename: `${partKey}.pdf`,
  mimeType: 'application/pdf',
  disposition: `attachment; filename="${partKey}.pdf"`,
  contentId: null,
  size: 10,
  bodyFormat: null,
  charset: null,
  inlineData: null,
  ...over,
});
const attachedMail = (
  key: string,
  thread: string,
  timestamp: number,
  unread: boolean,
  attachments: GmailAttachment[],
  sender = 'luis@studio.test',
) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.threadId = thread;
      p.timestamp = timestamp;
      p.labels = unread ? ['INBOX', 'UNREAD'] : ['INBOX'];
      p.attachments = attachments;
      Object.assign(p, {
        participants: [
          { role: 'sender', kind: 'email', value: sender },
          { role: 'to', kind: 'email', value: 'me@example.test' },
        ],
      });
    },
  });
/**
 * t-pdf: a read message with a PDF, then a later unread reply without one. t-sig: an unread message whose only part is
 * a signature logo the body shows in place. t-plain: no attachment. A Slack file and a Slack tombstone in 2 channels,
 * and a WhatsApp photo Brief never downloaded.
 */
function mailWithAttachments(): void {
  attachedMail('pdf', 't-pdf', 100, false, [pdfPart('report')]);
  attachedMail('pdf-reply', 't-pdf', 300, true, []);
  attachedMail('sig', 't-sig', 400, true, [
    pdfPart('logo', { mimeType: 'image/png', disposition: 'inline; filename="logo.png"', contentId: '<logo>' }),
  ]);
  attachedMail('plain', 't-plain', 500, true, []);
  for (const [key, channel, mode] of [
    ['file', 'C1', 'hosted'],
    ['tomb', 'C2', 'tombstone'],
  ] as const)
    seedRecord(db, 'slack', key, {
      edit: (p) => {
        if (p.source !== 'slack' || p.type !== 'message') return;
        p.conversationId = channel;
        p.nativeKey = `message:${channel}:${p.ts}`;
        p.attachments = [
          {
            key: `F-${key}`,
            name: 'plan.pdf',
            title: 'Plan',
            mimeType: mode === 'tombstone' ? null : 'application/pdf',
            size: 10,
            mode,
            downloadable: mode !== 'tombstone',
            externalUrl: null,
          },
        ];
      },
    });
  seedRecord(db, 'whatsapp', 'photo', {
    edit: (p) => {
      if (p.source !== 'whatsapp') return;
      p.attachments = [
        {
          key: 'media',
          mediaType: 'image',
          mimeType: 'image/jpeg',
          filename: 'photo.jpg',
          size: 42,
          caption: null,
          downloadable: true,
          unavailableAt: null,
        },
      ];
    },
  });
}

// Value: protects=the Attachments filter lists only whole conversations with a reported attachment, and each listed
// row (counts, unread state, target, reader) equals its row without the filter, in every order and page;
// fails_when=the filter is a per-message condition (t-pdf would count only its PDF message and target it), a signature
// logo or a Slack tombstone counts, a not-downloaded file does not, or a cursor drops the filter; why_new=9.1
// (harmonize-inbox-view-controls); seam=none
it('lists whole conversations with a reported attachment (Attachments)', () => {
  mailWithAttachments();
  const unfiltered = new Map(listInboxConversations(db, { limit: 50 }, now).rows.map((r) => [r.key, r]));
  const filtered = listInboxConversations(db, { limit: 50, attachments: true }, now);
  // t-pdf, the Slack file's channel and the WhatsApp chat (its photo never downloaded); not t-sig, t-plain or C2.
  const expected = ['gmail:pdf', 'slack:file', 'whatsapp:photo'].map((id) =>
    inboxConversationKey(inboxConversationOfRecord(db, id)!),
  );
  expect(filtered.rows.map((r) => r.key).sort()).toEqual(expected.sort());
  expect(unfiltered.size).toBe(6);
  for (const row of filtered.rows) expect(row).toEqual(unfiltered.get(row.key));
  // Whole: the later unread reply without a file is t-pdf's target, and both messages count.
  const email = listInboxConversations(db, { limit: 50, group: 'email', attachments: true }, now);
  expect(email.rows[0]).toMatchObject({
    messageCount: 2,
    unreadCount: 1,
    targetId: 'gmail:pdf-reply',
    targetUnread: true,
  });
  expect(email).toMatchObject({ conversationCount: 1, messageCount: 2 });
  // Unread: t-pdf by its reply's unread message; t-sig and t-plain stay out.
  const unread = listInboxConversations(db, { limit: 50, unread: true, group: 'email', attachments: true }, now);
  const unreadRows = listInboxConversations(db, { limit: 50, unread: true, group: 'email' }, now).rows;
  expect(unread.rows).toEqual(unreadRows.filter((r) => r.conversation.identity.id === 't-pdf'));
  // The reader's target is the same as without the filter.
  const target = (scope: InboxConversationScope) =>
    resolveInboxConversationTarget(db, { scope, recordId: 'gmail:pdf' }, now);
  expect(target({ group: 'email', attachments: true })).toEqual({
    ...target({ group: 'email' }),
    scope: { group: 'email', attachments: true },
  });
  // Sort and Attachments combine, page by page; Prioritized buckets take the filter too.
  const keys = filtered.rows.map((r) => r.key);
  for (const sort of ['newest', 'oldest', 'unread'] as const)
    expect(everyPage({ sort, attachments: true }, 1).rows, sort).toEqual(
      everyPage({ sort }, 50).rows.filter((r) => keys.includes(r.key)),
    );
  const attention = listInboxConversations(db, { limit: 50, mode: 'prioritized', attachments: true }, now);
  expect(attention.rows.every((r) => keys.includes(r.key))).toBe(true);
});

// Value: protects=People and Attachments combine (a conversation must be in both sets), a cursor is keyed by the
// Attachments filter, and the filter is refused outside All and Unread; fails_when=one set replaces the other,
// attachments is not in the scope key, or the schema accepts it on Starred; why_new=9.1; seam=none
it('combines Attachments with People, and keys the cursor by the filter', async () => {
  const ana = await anaInGmailAndSlack();
  // A file in Ana's thread (sent by Luis), and a file in a thread without Ana.
  attachedMail('ana-file', 't-ana', 50, false, [pdfPart('brief')]);
  attachedMail('luis-file', 't-luis-file', 60, false, [pdfPart('quote')]);
  const ids = (scope: InboxConversationScope) =>
    listInboxConversations(db, { limit: 50, ...scope }, now).rows.map((r) => r.conversation.identity.id);
  expect(ids({ group: 'email', attachments: true }).sort()).toEqual(['t-ana', 't-luis-file']);
  expect(ids({ group: 'email', contactId: ana }).sort()).toEqual(['t-ana']);
  expect(ids({ contactId: ana, attachments: true })).toEqual(['t-ana']);
  expect(
    listInboxConversations(db, { limit: 50, source: 'whatsapp', contactId: ana, attachments: true }, now),
  ).toMatchObject({ rows: [], conversationCount: 0, messageCount: 0, nextCursor: null });
  const first = listInboxConversations(db, { limit: 1, attachments: true }, now);
  expect(first.nextCursor).not.toBeNull();
  expect(() => listInboxConversations(db, { limit: 1, cursor: first.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(() =>
    listInboxConversations(db, { limit: 1, contactId: ana, attachments: true, cursor: first.nextCursor! }, now),
  ).toThrow('invalid-inbox-conversation-cursor');
  expect(inboxConversationScopeKey({ attachments: true })).not.toBe(inboxConversationScopeKey({}));
  expect(() => listInboxConversations(db, { limit: 1, view: 'starred', attachments: true }, now)).toThrow(
    'invalid-inbox-request',
  );
  expect(() => listInboxConversations(db, { limit: 1, attachments: false as unknown as true }, now)).toThrow(
    'invalid-inbox-request',
  );
});

// Value: protects=the list head counts follow the Attachments filter while the sidebar counts do not; fails_when=
// inboxGroupCounts ignores attachments, or the sidebar counts take it; why_new=9.1; seam=none
it('counts under the Attachments filter and leaves the sidebar counts unchanged', () => {
  mailWithAttachments();
  const sidebar = inboxFilterCounts(db, now);
  const counts = inboxGroupCounts(db, { group: 'email', attachments: true }, now);
  expect(counts.reduce((n, c) => n + c.messageCount, 0)).toBe(2);
  expect(counts.reduce((n, c) => n + c.conversationCount, 0)).toBe(1);
  const filtered = listInboxConversations(db, { limit: 50, attachments: true }, now);
  const all = inboxGroupCounts(db, { attachments: true }, now);
  expect(all.reduce((n, c) => n + c.messageCount, 0)).toBe(filtered.messageCount);
  expect(all.reduce((n, c) => n + c.conversationCount, 0)).toBe(filtered.conversationCount);
  expect(inboxFilterCounts(db, now)).toEqual(sidebar);
});

// ---- Favorites (compact-inbox-density-and-controls D5) ----
/** A Contact that holds the mail address `value`, as the projection would make it, with the same identity kind as Ana's. */
function mailContact(id: string, value: string): void {
  db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(id, id);
  db.prepare(
    `INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
    SELECT identity_kind,?,?,0 FROM contact_identity_holders WHERE identity_value='ana@studio.test' LIMIT 1`,
  ).run(value, id);
}
const favorite = (contactId: string, on = true) => setChatFavorite(db, { kind: 'contact', contactId }, on, now);
const identities = (scope: InboxConversationScope) =>
  listInboxConversations(db, { limit: 50, ...scope }, now).rows.map((r) => r.conversation.identity.id);

// Value: protects=the Favorites choice lists whole conversations in which at least 1 Favorite takes part, each once,
// under the source choice, with the same row as without the filter (inbox-filters "The People filter narrows the list to
// one Contact or to Favorites"); fails_when=a Favorite's conversation is missing, a shared one lists twice, a
// non-Favorite's conversation lists, or a row's counts or target change; why_new=compact-inbox-density-and-controls 3.2;
// seam=none
it('lists whole conversations of every Favorite once, under the source choice (Favorites)', async () => {
  const ana = await anaInGmailAndSlack();
  mailContact('luis', 'luis@studio.test');
  partyMail('zoe', 't-zoe', 400, true, 'zoe@studio.test');
  mailContact('zoe', 'zoe@studio.test');
  for (let n = 0; n < 30; n++) await stepContactProjection(db, 'US');
  favorite(ana);
  favorite('luis');
  const unfiltered = new Map(listInboxConversations(db, { limit: 50 }, now).rows.map((r) => [r.key, r]));
  const email = listInboxConversations(db, { limit: 50, group: 'email', favorites: true }, now);
  // t-ana holds Ana and Luis and lists once; Zoe is not a Favorite.
  expect(email.rows.map((r) => r.conversation.identity.id).sort()).toEqual(['t-ana', 't-luis']);
  for (const row of email.rows) {
    const plain = unfiltered.get(row.key)!;
    expect(row).toEqual(plain);
    expect([row.messageCount, row.unreadCount, row.targetId]).toEqual([
      plain.messageCount,
      plain.unreadCount,
      plain.targetId,
    ]);
  }
  expect(email).toMatchObject({ conversationCount: 2, messageCount: 3 });
  // Every source: Ana's Slack DM too.
  expect(identities({ favorites: true }).length).toBe(3);
  // The list head counts follow the choice; the sidebar counts do not.
  const sidebar = inboxFilterCounts(db, now);
  const counts = inboxGroupCounts(db, { group: 'email', favorites: true }, now);
  expect(counts.reduce((n, c) => n + c.conversationCount, 0)).toBe(2);
  expect(counts.reduce((n, c) => n + c.messageCount, 0)).toBe(3);
  expect(inboxFilterCounts(db, now)).toEqual(sidebar);
  // Prioritized buckets take the choice too.
  const keys = email.rows.map((r) => r.key);
  const attention = listInboxConversations(
    db,
    { limit: 50, mode: 'prioritized', group: 'email', favorites: true },
    now,
  );
  expect(attention.rows.every((r) => keys.includes(r.key))).toBe(true);
});

// Value: protects=Favorites pages through the existing cursor with no repeat or gap (spec "Favorites across pages and
// sources"); fails_when=the choice is applied to the shown page only, or a cursor drops it; why_new=3.2; seam=none
it('pages 60 Favorite conversations as 25, 25 and 10 with no repeat', async () => {
  const ana = await anaInGmailAndSlack();
  for (let n = 0; n < 59; n++) partyMail(`many-${n}`, `t-many-${n}`, 1000 + n, n % 2 === 0, 'ana@studio.test');
  partyMail('other', 't-other', 5000, true, 'zoe@studio.test');
  for (let n = 0; n < 30; n++) await stepContactProjection(db, 'US');
  favorite(ana);
  const { pages, rows } = everyPage({ group: 'email', favorites: true }, 25);
  // The 59 threads and t-ana.
  expect(pages.map((p) => p.rows.length)).toEqual([25, 25, 10]);
  expect(new Set(rows.map((r) => r.key)).size).toBe(60);
  expect(rows.some((r) => r.conversation.identity.id === 't-other')).toBe(false);
});

// Value: protects=no Favorites is an empty list, never the unfiltered list (spec "No Favorites"); Favorites and
// Attachments intersect; a cursor is keyed by the choice and a cursor from before a Favorite is removed is refused;
// fails_when=an empty set reads as everyone, one filter replaces the other, or a stale cursor continues with the new
// membership; why_new=3.2; seam=none
it('gives an empty list without Favorites, intersects Attachments, and refuses a cursor across a membership change', async () => {
  const ana = await anaInGmailAndSlack();
  expect(listInboxConversations(db, { limit: 50, favorites: true }, now)).toMatchObject({
    rows: [],
    conversationCount: 0,
    messageCount: 0,
    nextCursor: null,
  });
  expect(inboxGroupCounts(db, { favorites: true }, now).reduce((n, c) => n + c.conversationCount, 0)).toBe(0);
  favorite(ana);
  attachedMail('ana-file', 't-ana', 50, false, [pdfPart('brief')]);
  attachedMail('luis-file', 't-luis-file', 60, false, [pdfPart('quote')]);
  expect(identities({ group: 'email', favorites: true }).sort()).toEqual(['t-ana']);
  expect(identities({ favorites: true, attachments: true })).toEqual(['t-ana']);
  expect(inboxConversationScopeKey({ favorites: true })).not.toBe(inboxConversationScopeKey({}));
  expect(inboxConversationScopeKey({ favorites: true })).not.toBe(inboxConversationScopeKey({ contactId: ana }));
  const first = listInboxConversations(db, { limit: 1, favorites: true }, now);
  expect(first.nextCursor).not.toBeNull();
  expect(() => listInboxConversations(db, { limit: 1, cursor: first.nextCursor! }, now)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  // The same cursor still continues while the membership holds, and is refused once a Favorite is removed.
  expect(listInboxConversations(db, { limit: 1, favorites: true, cursor: first.nextCursor! }, now).rows).toHaveLength(
    1,
  );
  mailContact('luis', 'luis@studio.test');
  favorite('luis');
  const second = listInboxConversations(db, { limit: 1, favorites: true }, now);
  favorite('luis', false);
  expect(() => listInboxConversations(db, { limit: 1, favorites: true, cursor: second.nextCursor! }, now)).toThrow(
    'inbox-conversations-changed',
  );
  expect(() => listInboxConversations(db, { limit: 1, favorites: true, contactId: ana }, now)).toThrow(
    'invalid-inbox-request',
  );
});

// ---- Priority groups (add-inbox-priorities D7) ----
const ATTENTION: InboxConversationScope = { mode: 'prioritized', bucket: 'attention' };
/** A stored match of `record` with `priority` at a probability above the threshold. */
const match = (record: string, priority: Priority, probability = 0.9) =>
  writePriorityAnswers(
    db,
    [{ recordId: record, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability }],
    now,
  );
/** Each row's conversation identity and group id (`null` when the row has no group). */
const grouped = (rows: InboxConversationPage['rows']) =>
  rows.map((r) => [r.conversation.identity.id, r.priorityGroup?.id ?? null]);
/** A read Gmail thread message: incoming with no Always fact, so it waits only by a priority match. */
const mail = (key: string, thread: string, timestamp: number) => sortedMail(key, thread, timestamp, false).id;
/** An incoming iMessage chat, which waits by an Always fact (direct messages are Always by default). */
const alwaysChat = (key: string, timestamp: number) => {
  const record = messages(key, `${key}-chat`, timestamp);
  const ref = inboxConversationOfRecord(db, record.id)!;
  setConversationAttention(db, ref, 'always', now);
  return { id: record.id, chat: ref.identity.id };
};

// Value: protects=the spec scenario "Group order": Today-marked priorities first, then Urgent and important, then the
// Always group last, each row naming its group; fails_when=the bucket stays in time order or a row lacks its group;
// why_new=3.1 (add-inbox-priorities); seam=none
it('lists the attention bucket by group: Today first, then by quadrant, then Always', () => {
  const always = alwaysChat('always', 900);
  const ship = mail('ship', 'ship-thread', 800);
  const hire = mail('hire', 'hire-thread', 100);
  setPriorityMatchingOn(db, true);
  const hirePriority = addPriority(db, 2, 'Hire a platform lead', now);
  const shipPriority = addPriority(db, 1, 'Ship the release', now);
  setPriorityToday(db, hirePriority.id, true, now);
  match(hire, hirePriority);
  match(ship, shipPriority);
  const page = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  expect(page.rows.map((r) => r.priorityGroup)).toEqual([
    { id: hirePriority.id, text: 'Hire a platform lead', today: true },
    { id: shipPriority.id, text: 'Ship the release', today: false },
    { id: 'always' },
  ]);
  expect(page.rows.map((r) => r.targetId)).toEqual([hire, ship, always.id]);
  expect(page.conversationCount).toBe(3);
  expect(page.messageCount).toBe(3);
});

it('summarizes all priority groups and pages each after assigning conversations', () => {
  setPriorityMatchingOn(db, true);
  const first = addPriority(db, 1, 'First', now);
  const second = addPriority(db, 1, 'Second', now);
  for (let i = 0; i < 28; i++) match(sortedMail('first-' + i, 'first-' + i, 100 + i, i === 0).id, first);
  match(sortedMail('second', 'second', 900, true).id, second);
  const load = (priorityWindow: 'first' | { groupId: string }, cursor?: string) =>
    listInboxConversations(db, { ...ATTENTION, priorityWindow, limit: 25, ...(cursor ? { cursor } : {}) }, now);
  expect(load('first').priorityGroups?.map((h) => [h.group.id, h.count, h.unreadCount])).toEqual([
    [first.id, 28, 1],
    [second.id, 1, 1],
  ]);
  expect(load('first').rows).toHaveLength(25);
  const scope = { groupId: first.id };
  const page = load(scope);
  const remaining = load(scope, page.nextCursor!).rows;
  expect([...page.rows, ...remaining].map((row) => row.conversation.identity.id)).toEqual(
    Array.from({ length: 28 }, (_, index) => 'first-' + (27 - index)),
  );
  expect(load({ groupId: second.id }).rows[0]?.conversation.identity.id).toBe('second');
  expect(() => load({ groupId: second.id }, page.nextCursor!)).toThrow();
});

it('previews and opens the newest waiting message for the assigned priority', () => {
  setPriorityMatchingOn(db, true);
  const first = addPriority(db, 1, 'First', now),
    second = addPriority(db, 2, 'Second', now);
  const target = mail('first', 'shared', 100);
  match(target, first);
  match(mail('second', 'shared', 200), second);
  mail('context', 'shared', 300);
  expect(listInboxConversations(db, { ...ATTENTION, limit: 1 }, now).rows[0]).toMatchObject({
    priorityGroup: { id: first.id },
    representative: { id: target },
    targetId: target,
    messageCount: 2,
  });
});

it('hides an old priority match after its text changes and targets the remaining match', () => {
  setPriorityMatchingOn(db, true);
  const first = addPriority(db, 1, 'First', now);
  const second = addPriority(db, 2, 'Second', now);
  const stale = mail('stale', 'shared', 100);
  const current = mail('current', 'shared', 200);
  match(stale, first);
  match(current, second);
  editPriorityText(db, first.id, 'Revised first', now + 1);
  const page = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now + 1);
  expect(page.rows).toMatchObject([
    {
      priorityGroup: { id: second.id },
      representative: { id: current },
      targetId: current,
      messageCount: 1,
    },
  ]);
  expect(page.conversationCount).toBe(1);
  expect(page.messageCount).toBe(1);
});

it('applies date bounds to the representatives and totals of priority groups', () => {
  setPriorityMatchingOn(db, true);
  const priority = addPriority(db, 1, 'Ship the release', now);
  const target = mail('in-range', 'release-thread', 200);
  match(target, priority);
  match(mail('too-recent', 'release-thread', 300), priority);
  match(mail('too-old', 'older-thread', 99), priority);

  const page = listInboxConversations(db, { ...ATTENTION, limit: 50, dateBounds: { from: 100, before: 300 } }, now);
  expect(page).toMatchObject({
    conversationCount: 1,
    messageCount: 1,
    rows: [{ representative: { id: target }, targetId: target, priorityGroup: { id: priority.id } }],
  });
});

// Value: protects=the spec scenarios "A priority that is not active" and "A Today mark activates it"; fails_when=an
// inactive match makes a group or a Today mark does not; why_new=3.1 (add-inbox-priorities); seam=none
it('shows no group for a priority that is not active, and a Today mark activates it', () => {
  const urgent = mail('urgent', 'urgent-thread', 300);
  const other = mail('other', 'other-thread', 200);
  setPriorityMatchingOn(db, true);
  const notActive = addPriority(db, 3, 'Answer the vendor', now);
  match(urgent, notActive);
  expect(listInboxConversations(db, { ...ATTENTION, limit: 50 }, now).rows).toEqual([]);
  // An active priority elsewhere puts groups in use; the inactive match still makes no group.
  const active = addPriority(db, 1, 'Ship the release', now);
  match(other, active);
  expect(grouped(listInboxConversations(db, { ...ATTENTION, limit: 50 }, now).rows)).toEqual([
    ['other-thread', active.id],
  ]);
  setPriorityToday(db, notActive.id, true, now);
  const page = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  expect(grouped(page.rows)).toEqual([
    ['urgent-thread', notActive.id],
    ['other-thread', active.id],
  ]);
  expect(page.rows[0]?.priorityGroup).toEqual({ id: notActive.id, text: 'Answer the vendor', today: true });
});

// Value: protects=the spec scenario "Two active priorities" and the conversation rule (smallest group among the
// messages that wait, not among all); fails_when=a conversation shows twice, under a later group, or under the group
// of a done message; why_new=3.1 (add-inbox-priorities); seam=none
it('shows a conversation once, under the first group of its waiting messages', () => {
  setPriorityMatchingOn(db, true);
  const first = addPriority(db, 1, 'First', now),
    second = addPriority(db, 1, 'Second', now),
    third = addPriority(db, 1, 'Third', now);
  const both = mail('both', 'both-thread', 500);
  match(both, first);
  match(both, third);
  // Two waiting messages of one thread: the older one matches the first priority.
  match(mail('pair-new', 'pair-thread', 400), third);
  match(mail('pair-old', 'pair-thread', 50), first);
  // A thread whose first-priority message is done: only its newer, third-priority message waits.
  const doneOld = mail('done-old', 'done-thread', 60);
  match(doneOld, first);
  match(mail('done-new', 'done-thread', 450), third);
  setConversationDone(db, inboxConversationOfRecord(db, doneOld)!, 60, now);
  const page = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  expect(grouped(page.rows)).toEqual([
    ['both-thread', first.id],
    ['pair-thread', first.id],
    ['done-thread', third.id],
  ]);
  expect(page.rows.map((r) => r.messageCount)).toEqual([1, 2, 1]);
  // The second priority has no waiting conversation, so no row is in its group.
  expect(page.rows.some((r) => r.priorityGroup?.id === second.id)).toBe(false);
});

// Value: protects=the spec scenarios "Oldest first" and "A page boundary inside a group": the groups keep their order,
// each group follows the Sort choice, and pages continue a group with no repeat or gap; fails_when=Oldest first
// reverses the groups, or a cursor drops the group and restarts or repeats it; why_new=3.1 (add-inbox-priorities)
it('keeps the group order under Oldest first and across pages inside a group', () => {
  const always = [alwaysChat('always-0', 1000), alwaysChat('always-1', 1001)].map((c) => c.chat);
  setPriorityMatchingOn(db, true);
  const a = addPriority(db, 1, 'A', now),
    b = addPriority(db, 2, 'B', now);
  for (let i = 0; i < 5; i++) match(mail(`a-${i}`, `a-${i}`, 100 + i * 10), a);
  for (let i = 0; i < 3; i++) match(mail(`b-${i}`, `b-${i}`, 105 + i * 10), b);
  const expected = (order: 'newest' | 'oldest') => {
    const within = (ids: string[]) => (order === 'newest' ? [...ids].reverse() : ids);
    return [...within(['a-0', 'a-1', 'a-2', 'a-3', 'a-4']), ...within(['b-0', 'b-1', 'b-2']), ...within(always)];
  };
  for (const sort of ['newest', 'oldest'] as const) {
    const single = listInboxConversations(db, { ...ATTENTION, sort, limit: 50 }, now);
    expect(single.rows.map((r) => r.conversation.identity.id)).toEqual(expected(sort));
    const { pages, rows } = everyPage({ ...ATTENTION, sort }, 2);
    expect(pages.map((p) => p.rows.length)).toEqual([2, 2, 2, 2, 2]);
    expect(rows).toEqual(single.rows);
    for (const p of pages) expect([p.conversationCount, p.messageCount]).toEqual([10, 10]);
  }
});

// Value: protects=Unread first inside a group: the group leads, then the unread part, then the read part, across
// pages; fails_when=the unread part spans all groups or a cursor loses its group or part; why_new=3.1
// (add-inbox-priorities); seam=none
it('orders Unread first inside each group, across pages', () => {
  setPriorityMatchingOn(db, true);
  const a = addPriority(db, 1, 'A', now),
    b = addPriority(db, 1, 'B', now);
  // B's unread thread is the newest of all; A has one read and one unread thread.
  match(sortedMail('b-unread', 'b-unread', 900, true).id, b);
  match(sortedMail('b-read', 'b-read', 800, false).id, b);
  match(sortedMail('a-read', 'a-read', 700, false).id, a);
  match(sortedMail('a-unread', 'a-unread', 100, true).id, a);
  const single = listInboxConversations(db, { ...ATTENTION, sort: 'unread', limit: 50 }, now);
  expect(single.rows.map((r) => r.conversation.identity.id)).toEqual(['a-unread', 'a-read', 'b-unread', 'b-read']);
  expect(single.rows.map((r) => r.priorityGroup?.id)).toEqual([a.id, a.id, b.id, b.id]);
  const { pages, rows } = everyPage({ ...ATTENTION, sort: 'unread' }, 1);
  expect(pages).toHaveLength(4);
  expect(rows).toEqual(single.rows);
});

// Value: protects=Always remains a group with matching off and a priority catalog change invalidates the page;
// fails_when=matching off removes the Always heading or a stale cursor continues after a catalog change;
// why_new=focus-prioritized-inbox; seam=none
it('keeps the Always group with matching off and refuses stale priority cursors', () => {
  for (let i = 0; i < 3; i++) alwaysChat(`always-${i}`, 100 + i);
  const plain = listInboxConversations(db, { ...ATTENTION, limit: 1 }, now);
  expect(plain.rows.map((r) => r.priorityGroup)).toEqual([{ id: 'always' }]);
  expect(plain.nextCursor).not.toBeNull();
  // Matching on with no active priority keeps the same Always rows.
  setPriorityMatchingOn(db, true);
  const unchanged = listInboxConversations(db, { ...ATTENTION, limit: 1 }, now);
  expect(unchanged.rows).toEqual(plain.rows);
  const priority = addPriority(db, 1, 'Ship the release', now);
  expect(() => listInboxConversations(db, { ...ATTENTION, limit: 1, cursor: unchanged.nextCursor! }, now)).toThrow(
    'inbox-conversations-changed',
  );
  const groupedPage = listInboxConversations(db, { ...ATTENTION, limit: 1 }, now);
  expect(groupedPage.rows.map((r) => r.priorityGroup)).toEqual([{ id: 'always' }]);
  removePriority(db, priority.id, now);
  expect(() => listInboxConversations(db, { ...ATTENTION, limit: 1, cursor: groupedPage.nextCursor! }, now)).toThrow(
    'inbox-conversations-changed',
  );
});

// Value: protects=groups change only Needs your attention: the other buckets and Standard keep their order and carry
// no group; fails_when=another list is grouped or its rows carry a group; why_new=3.1 (add-inbox-priorities)
it('leaves the other buckets and Standard ungrouped while groups are in use', () => {
  const caught = mail('caught', 'caught-thread', 900);
  const waiting = mail('waiting', 'waiting-thread', 100);
  setPriorityMatchingOn(db, true);
  match(waiting, addPriority(db, 1, 'Ship the release', now));
  const other = listInboxConversations(db, { mode: 'prioritized', bucket: 'caught-up', limit: 50 }, now);
  expect(other.rows.map((r) => [r.targetId, r.priorityGroup])).toEqual([[caught, null]]);
  const standard = listInboxConversations(db, { limit: 50 }, now);
  expect(standard.rows.map((r) => [r.targetId, r.priorityGroup])).toEqual([
    [caught, null],
    [waiting, null],
  ]);
});

// Value: protects=a mail account with more than 500 waiting threads keeps the group order (the named path, not the
// time walk); fails_when=the grouped bucket walks the time index and lists by time alone; why_new=3.1
// (add-inbox-priorities D7); seam=none
it('groups a mail account of more than 500 waiting threads by the named path', () => {
  setPriorityMatchingOn(db, true);
  const a = addPriority(db, 1, 'A', now),
    b = addPriority(db, 1, 'B', now);
  const answers: Parameters<typeof writePriorityAnswers>[1] = [];
  for (let i = 0; i < 502; i++) {
    // Every other thread is in A, so the two groups interleave in time.
    const priority = i % 2 === 0 ? a : b;
    answers.push({
      recordId: mail(`t-${i}`, `t-${i}`, 1000 + i),
      priorityId: priority.id,
      textUpdatedAt: priority.textUpdatedAt,
      probability: 0.9,
    });
  }
  writePriorityAnswers(db, answers, now);
  const { pages, rows } = everyPage(ATTENTION, 25);
  expect(rows).toHaveLength(502);
  expect(new Set(rows.map((r) => r.key)).size).toBe(502);
  expect(pages[0]!.conversationCount).toBe(502);
  expect(rows.map((r) => r.priorityGroup?.id)).toEqual([
    ...Array<string>(251).fill(a.id),
    ...Array<string>(251).fill(b.id),
  ]);
  const times = rows.slice(0, 251).map((r) => r.representative.timestamp ?? 0);
  expect(times).toEqual([...times].sort((x, y) => y - x));
});

// Value: protects=the group rule agrees with the wait rule: an Always message that also matches an active priority is
// in that priority's group; an Always message whose only match is inactive or below the threshold is in Always;
// fails_when=the group rank reads a match that the wait rule does not count, or ignores one it counts; why_new=3.1 fix 1
it('puts an Always message in the group of its active match, and in Always when its match does not count', () => {
  setPriorityMatchingOn(db, true);
  const active = addPriority(db, 1, 'Ship the release', now),
    inactive = addPriority(db, 3, 'Answer the vendor', now);
  const matched = alwaysChat('matched', 100),
    inactiveOnly = alwaysChat('inactive', 300),
    below = alwaysChat('below', 200);
  match(matched.id, active);
  match(inactiveOnly.id, inactive);
  match(below.id, active, 0.49);
  const page = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  expect(grouped(page.rows)).toEqual([
    [matched.chat, active.id],
    [inactiveOnly.chat, 'always'],
    [below.chat, 'always'],
  ]);
});

// Value: protects=matching off keeps Always rows in their old order even when a priority exists;
// fails_when=an unanswered match creates a priority group or changes the row order;
// why_new=focus-prioritized-inbox; seam=none
it('lists only the Always group in time order while matching is off', () => {
  const older = alwaysChat('older', 100),
    newer = alwaysChat('newer', 200);
  const before = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  match(older.id, addPriority(db, 1, 'Ship the release', now));
  const off = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  expect(grouped(off.rows)).toEqual([
    [newer.chat, 'always'],
    [older.chat, 'always'],
  ]);
  expect(off.rows).toEqual(before.rows);
  setPriorityMatchingOn(db, true);
  expect(grouped(listInboxConversations(db, { ...ATTENTION, limit: 50 }, now).rows)[0]).toEqual([
    older.chat,
    expect.any(String),
  ]);
});

// Value: protects=a page boundary inside the Always group: its cursor carries ALWAYS_GROUP_RANK and the next page
// continues Always with no repeat or gap; fails_when=the Always rank is lost or clamped in the cursor; why_new=3.1 fix 1
it('continues the Always group across a page boundary', () => {
  setPriorityMatchingOn(db, true);
  const priority = addPriority(db, 1, 'Ship the release', now);
  match(mail('ship', 'ship-thread', 50), priority);
  for (let i = 0; i < 5; i++) alwaysChat(`always-${i}`, 100 + i);
  const single = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now);
  expect(single.rows.map((r) => r.priorityGroup?.id)).toEqual([priority.id, ...Array<string>(5).fill('always')]);
  const { pages, rows } = everyPage(ATTENTION, 2);
  expect(pages.map((p) => p.rows.length)).toEqual([2, 2, 2]);
  expect(rows).toEqual(single.rows);
  const body = JSON.parse(Buffer.from(pages[0]!.nextCursor!.split('.')[1]!, 'base64url').toString('utf8')) as {
    group?: number;
  };
  expect(body.group).toBe(ALWAYS_GROUP_RANK);
});

// Value: protects=a muted conversation with a stored match does not wait and gives no group; fails_when=a match
// overrides an effective Never or the muted section carries a group; why_new=3.1 fix 1
it('keeps a muted conversation with a match out of Needs your attention and out of every group', () => {
  setPriorityMatchingOn(db, true);
  const priority = addPriority(db, 1, 'Ship the release', now);
  const waiting = mail('waiting', 'waiting-thread', 100);
  match(waiting, priority);
  const muted = alwaysChat('muted', 200);
  match(muted.id, priority);
  setMessageAttention(db, 'direct', 'imessage', 'never');
  expect(grouped(listInboxConversations(db, { ...ATTENTION, limit: 50 }, now).rows)).toEqual([
    ['waiting-thread', priority.id],
  ]);
  const mutedPage = listInboxConversations(db, { mode: 'prioritized', bucket: 'muted', limit: 50 }, now);
  expect(grouped(mutedPage.rows)).toEqual([[muted.chat, null]]);
});

// unify-teams-shared-surfaces 5.2: Teams conversations are rows of the one Inbox list (inbox-conversations delta).
const TEAMS_KEY = 'tenant:alex@example.org';
const day = Date.UTC(2026, 11, 14);
const at = (hours: number, minutes: number) => day + (hours * 60 + minutes) * 60_000;

// Value: protects=one sort across Slack, Teams and Gmail; fails_when=Teams is not an Inbox source or sorts apart;
// why_new=inbox-conversations delta "Newest first across sources"; seam=none
it('lists Slack, Teams and Gmail conversations newest first in one list', () => {
  const slackTime = at(9, 50);
  seedRecord(db, 'slack', 'slack-late', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') {
        p.conversationId = 'D1';
        p.ts = `${slackTime / 1000}.000000`;
        p.nativeKey = `message:D1:${p.ts}`;
        p.timestamp = slackTime;
      }
    },
  });
  commitTeamsPage(db, TEAMS_KEY, {
    conversations: [{ kind: 'direct', id: 'dm', name: 'Mina Torres' }],
    messages: [teamsTestMessage('dm', 'hello', at(9, 15))],
  });
  seedRecord(db, 'gmail', 'mail', {
    edit: (p) => {
      if (p.source === 'gmail') p.timestamp = at(8, 16);
    },
  });
  const rows = listInboxConversations(db, { limit: 25, sort: 'newest' }, now).rows;
  expect(rows.map((row) => row.conversation.source)).toEqual(['slack', 'teams', 'gmail']);
  expect(rows[1]?.representative).toMatchObject({ source: 'teams', preview: 'message hello', label: 'Mina Torres' });
});

// Value: protects=one pager over every source; fails_when=Teams rows page apart from the others; why_new=inbox-conversations
// delta "One pager"; seam=none
it('pages 30 conversations of several sources, 6 of them Teams, under one cursor and one total', () => {
  for (let i = 0; i < 24; i++) messages(`chat-${i}`, `chat-${i}`, at(7, i));
  commitTeamsPage(db, TEAMS_KEY, {
    conversations: Array.from({ length: 6 }, (_, i) => ({
      kind: 'direct' as const,
      id: `dm-${i}`,
      name: `Person ${i}`,
    })),
    messages: Array.from({ length: 6 }, (_, i) => teamsTestMessage(`dm-${i}`, `m-${i}`, at(8, i))),
  });
  const first = listInboxConversations(db, { limit: 25 }, now);
  expect(first.rows).toHaveLength(25);
  expect(first.conversationCount).toBe(30);
  expect(first.rows.slice(0, 6).every((row) => row.conversation.source === 'teams')).toBe(true);
  const second = listInboxConversations(db, { limit: 25, cursor: first.nextCursor! }, now);
  expect(second.rows).toHaveLength(5);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.rows, ...second.rows].map((row) => row.key)).size).toBe(30);
});

// Value: protects=a Teams row's counts, star and filters, and the preview after a deletion; fails_when=the Teams entries of
// PROVIDER_UNREAD_SQL, SOURCE_STAR_ORIGIN, REPORTED_ATTACHMENTS or the representative are missing or wrong;
// why_new=unify-teams-shared-surfaces 5.2; seam=none
it('gives a Teams row its counts, star and filters, and previews the newest remaining message', () => {
  const now = at(12, 0);
  const account = commitTeamsPage(db, TEAMS_KEY, {
    conversations: [
      { kind: 'group', id: 'files', name: 'Launch crew' },
      { kind: 'direct', id: 'plain', name: 'Mina Torres' },
    ],
    messages: [
      teamsTestMessage('files', 'old', at(9, 0), { read: true, files: [{ id: 'f1', name: 'plan.pdf' }] }),
      teamsTestMessage('files', 'unread', at(9, 5), { read: false }),
      // Teams reported no read state: the message is not unread.
      teamsTestMessage('files', 'unknown', at(9, 10)),
      teamsTestMessage('plain', 'only', at(8, 0), { read: true }),
    ],
  });
  setMessageStar(db, teamsRecordId(db, TEAMS_KEY, 'files', 'old'), true, false, now);
  const row = (scope: InboxConversationScope = {}) =>
    listInboxConversations(db, { limit: 25, ...scope }, now).rows.find((r) => r.conversation.identity.id === 'files');
  expect(row()).toMatchObject({
    conversation: { source: 'teams', accountId: account, identity: { kind: 'native', id: 'files' } },
    messageCount: 3,
    unreadCount: 1,
    starred: true,
    stars: ['brief'],
    targetId: teamsRecordId(db, TEAMS_KEY, 'files', 'unknown'),
  });
  expect(row()?.representative).toMatchObject({ preview: 'message unknown', unread: false, label: 'Launch crew' });
  // Attachments: only the conversation whose message reports a file.
  expect(listInboxConversations(db, { limit: 25, attachments: true }, now).rows.map((r) => r.key)).toEqual([
    row()!.key,
  ]);
  // Unread: only the conversation with an unread message.
  expect(listInboxConversations(db, { limit: 25, unread: true }, now).rows.map((r) => r.key)).toEqual([row()!.key]);
  // Date bounds: the conversation whose messages are all earlier leaves.
  expect(
    listInboxConversations(db, { limit: 25, dateBounds: { from: at(8, 30), before: at(10, 0) } }, now).rows.map(
      (r) => r.conversation.identity.id,
    ),
  ).toEqual(['files']);
  // People: a Contact with no Teams identity lists no Teams conversation.
  const contact = db
    .prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('c1','Ana',0,0) RETURNING id")
    .pluck()
    .get() as string;
  expect(listInboxConversations(db, { limit: 25, contactId: contact }, now).rows).toEqual([]);
  // Teams deletes the newest message: the row previews the newest remaining one.
  commitTeamsPage(db, TEAMS_KEY, {
    conversations: [{ kind: 'group', id: 'files', name: 'Launch crew' }],
    messages: [teamsTestMessage('files', 'unknown', at(9, 10), { deleted: true, revision: 2 })],
  });
  expect(row()).toMatchObject({ messageCount: 2, targetId: teamsRecordId(db, TEAMS_KEY, 'files', 'unread') });
  expect(row()?.representative.preview).toBe('message unread');
});

// Value: protects=Brief's own read, star and done choices apply to Teams through the shared owners, never through a
// Teams action; fails_when=a Teams record cannot take a record_read_state choice, a Teams star is missing from Starred or
// Done does not hide the conversation; why_new=unify-teams-shared-surfaces 5.3; seam=none
it('keeps Mark unread, stars and Done of a Teams conversation in Brief', () => {
  const now = at(12, 0);
  const account = commitTeamsPage(db, TEAMS_KEY, {
    conversations: [{ kind: 'direct', id: 'dm', name: 'Mina Torres' }],
    messages: [
      teamsTestMessage('dm', 'first', at(9, 0), { read: true }),
      teamsTestMessage('dm', 'second', at(9, 5), { read: true }),
    ],
  });
  const ref = { source: 'teams' as const, accountId: account, identity: { kind: 'native' as const, id: 'dm' } };
  const unread = () => inboxFilterCounts(db, now).find((row) => row.source === 'teams');
  expect(listInboxConversations(db, { limit: 25, unread: true }, now).rows).toEqual([]);
  // Mark unread from the row: a local choice on the newest message, and no Teams action.
  expect(markVisibleChatRecords(db, [teamsRecordId(db, TEAMS_KEY, 'dm', 'second')], false, now)).toEqual([account]);
  expect(db.prepare('SELECT read FROM record_read_state').pluck().all()).toEqual([0]);
  expect(listInboxConversations(db, { limit: 25, unread: true }, now).rows.map((r) => r.key)).toEqual([
    inboxConversationKey(ref),
  ]);
  expect(unread()).toMatchObject({ unread: 1 });
  expect(db.prepare('SELECT count(*) FROM teams_attempts').pluck().get()).toBe(0);
  // A message star lists the conversation once in Starred.
  setMessageStar(db, teamsRecordId(db, TEAMS_KEY, 'dm', 'first'), true, false, now);
  setMessageStar(db, teamsRecordId(db, TEAMS_KEY, 'dm', 'second'), true, false, now);
  const starred = listInboxConversations(db, { limit: 25, view: 'starred' }, now);
  expect(starred.rows.map((r) => r.key)).toEqual([inboxConversationKey(ref)]);
  expect(starred.rows[0]).toMatchObject({ starred: true, stars: ['brief'] });
  // Done hides the waiting conversation from Needs your attention, and undo restores it.
  setConversationAttention(db, ref, 'always', now);
  const waiting = () =>
    listInboxConversations(db, { limit: 25, mode: 'prioritized', bucket: 'attention' }, now).rows.map((r) => r.key);
  expect(waiting()).toEqual([inboxConversationKey(ref)]);
  setConversationDone(db, ref, at(9, 5), now);
  expect(waiting()).toEqual([]);
  undoConversationDone(db, ref, now);
  expect(waiting()).toEqual([inboxConversationKey(ref)]);
});
