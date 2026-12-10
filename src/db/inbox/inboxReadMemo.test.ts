import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly, type Db } from '../index';
import { seedRecord, startChatUnreadAt } from '../rag/testing';
import { inboxConversationOfRecord, listInboxConversations } from './inboxConversations';
import { chatUnreadBoundaries, inboxAccountCounts, visibleInboxAccounts } from './inboxMembership';
import { setRecordRead } from './recordReadState';
import { CHAT_UNREAD_SEED_MS } from './chatUnreadStarts';
import type { InboxConversationRequest } from '../../shared/web/inboxConversations';
import { stepContactProjection, contactProjectionStatus } from '../contacts/contactProjection';
import { setContactAttention } from '../contacts/contactProfiles';
import { setChatConversationStar } from '../chat/chatFavorites';

let dir: string;
let db: Db;
let reader: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-inbox-memo-'));
  db = open(join(dir, 'brief.db'));
  reader = openReadOnly(join(dir, 'brief.db'));
});
afterEach(() => {
  reader.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const NOW = Date.parse('2026-10-13T12:00:00Z');
/** As the reader worker answers: one deferred read transaction per read. */
const inRead = <T>(conn: Db, fn: () => T): T => conn.transaction(fn).deferred();
/** The same read on a new read-only connection, whose memo is empty. */
const fresh = <T>(fn: (conn: Db) => T): T => {
  const conn = openReadOnly(join(dir, 'brief.db'));
  try {
    return inRead(conn, () => fn(conn));
  } finally {
    conn.close();
  }
};
const page = (conn: Db, request: InboxConversationRequest, now = NOW) =>
  inRead(conn, () => listInboxConversations(conn, request, now));
const counts = (conn: Db, filter: { unread?: boolean } = {}) => inRead(conn, () => inboxAccountCounts(conn, filter));
/** Counts the statements prepared on `conn` from here whose SQL contains `marker`. */
const prepared = (conn: Db, marker: string): (() => number) => {
  const spy = vi.spyOn(conn, 'prepare');
  return () => spy.mock.calls.filter(([sql]) => String(sql).includes(marker)).length;
};
const mail = (key: string, thread: string, timestamp: number) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = thread;
        p.timestamp = timestamp;
      }
    },
  });
const incomingChat = (source: 'imessage' | 'whatsapp', key: string, timestamp: number) =>
  seedRecord(db, source, key, {
    edit: (p) => {
      if (p.source === source) {
        p.timestamp = timestamp;
        p.direction = 'incoming';
      }
    },
  });

// Value: protects=the memo key's chat input is each chat account's fixed unread start, read from the table, never `now` (D5); fails_when=the boundary ignores the start, reads a non-chat account or depends on the clock; why_new=durable unread replaces the window boundary; seam=none
it('reports each chat account’s fixed unread start, whatever the time', () => {
  const chat = incomingChat('imessage', 'aging', 100);
  mail('m1', 't1', 100);
  startChatUnreadAt(db, chat.account_id, NOW - CHAT_UNREAD_SEED_MS);
  const accounts = visibleInboxAccounts(db);
  expect(chatUnreadBoundaries(db, accounts)).toEqual([NOW - CHAT_UNREAD_SEED_MS]);
});

const ALL: InboxConversationRequest = { mode: 'standard', unread: false, limit: 25 };
const GROUPING = 'groups AS MATERIALIZED';
const RANKED_GROUPING = 'waiting AS MATERIALIZED';

// Value: protects=the 30 s refresh, warm refills and the quiet page-1 re-read touch no group when nothing changed (spec: A refresh with nothing new); fails_when=a repeat regroups or differs from a fresh read; why_new=new behaviour; seam=none
it('answers a repeated page without regrouping, equal to a fresh read', () => {
  mail('m1', 't1', NOW - 2000);
  mail('m2', 't2', NOW - 1000);
  const first = page(reader, ALL);
  const grouping = prepared(reader, GROUPING);
  const second = page(reader, ALL);
  expect(grouping()).toBe(0);
  expect(second).toEqual(first);
  expect(second).toEqual(fresh((c) => listInboxConversations(c, ALL, NOW)));
});

// Value: protects=a sync's new message shows on the next read (spec: A message arrives); fails_when=the memo misses another connection's commit; why_new=new behaviour; seam=none
it('shows a message another connection commits', () => {
  mail('m1', 't1', NOW - 2000);
  const before = page(reader, ALL);
  mail('m2', 't2', NOW - 1000);
  const after = page(reader, ALL);
  expect(after.conversationCount).toBe(before.conversationCount + 1);
  expect(after).toEqual(fresh((c) => listInboxConversations(c, ALL, NOW)));
});

// Value: protects=a local read choice changes Unread at once (spec: A local read choice); fails_when=the memo keeps the unread row; why_new=new behaviour; seam=none
it('follows a local read choice', () => {
  const target = mail('m1', 't1', NOW - 2000);
  mail('m2', 't2', NOW - 1000);
  const unread: InboxConversationRequest = { ...ALL, unread: true };
  setRecordRead(db, target.id, false, NOW);
  const before = page(reader, unread);
  setRecordRead(db, target.id, true, NOW);
  const after = page(reader, unread);
  expect(after.conversationCount).toBe(before.conversationCount - 1);
  expect(after).toEqual(fresh((c) => listInboxConversations(c, unread, NOW)));
});

// Value: protects=spec "A chat message ages out of the unread window": with no commit, an unopened chat message after its start is still unread later, and the held answer is returned without regrouping; fails_when=time leaks into the key again, or the answer drops the message; why_new=durable unread; seam=injected now
it('passing time alone returns the held answer', () => {
  for (const source of ['imessage', 'whatsapp'] as const) {
    const chat = incomingChat(source, `aging-${source}`, NOW - 60_000);
    startChatUnreadAt(db, chat.account_id, NOW - CHAT_UNREAD_SEED_MS);
    const unread: InboxConversationRequest = { source, unread: true, limit: 25 };
    const first = page(reader, unread, NOW);
    expect(first.conversationCount).toBe(1);
    const grouping = prepared(reader, GROUPING);
    const later = page(reader, unread, NOW + CHAT_UNREAD_SEED_MS + 30 * 86_400_000);
    expect(grouping()).toBe(0);
    vi.restoreAllMocks();
    expect(later).toEqual(first);
    expect(later).toEqual(fresh((c) => listInboxConversations(c, unread, NOW + CHAT_UNREAD_SEED_MS + 30 * 86_400_000)));
  }
});

// Value: protects=no answer is shown for another view, cursor or page size (spec: A different view; Review Focus 3); fails_when=any request field is left out of the key; why_new=new behaviour; seam=none
it('answers each request for itself', () => {
  for (let i = 0; i < 3; i++) mail(`m${i}`, `t${i}`, NOW - 1000 * (i + 1));
  incomingChat('imessage', 'c1', NOW - 500);
  const requests: InboxConversationRequest[] = [
    ALL,
    { ...ALL, unread: true },
    { ...ALL, source: 'gmail' },
    { ...ALL, group: 'messaging' },
    { ...ALL, limit: 1 },
  ];
  for (const request of requests) page(reader, request);
  for (const request of requests)
    expect(page(reader, request)).toEqual(fresh((c) => listInboxConversations(c, request, NOW)));
  const cursor = page(reader, { ...ALL, limit: 1 }).nextCursor!;
  expect(page(reader, { ...ALL, limit: 1, cursor })).toEqual(
    fresh((c) => listInboxConversations(c, { ...ALL, limit: 1, cursor }, NOW)),
  );
});

// Value: protects=main's writable connection never serves a page its own write made stale (D2); fails_when=the writer memoizes; why_new=new behaviour; seam=none
it('never answers from memory on a writable connection', () => {
  mail('m1', 't1', NOW - 2000);
  const before = page(db, ALL);
  mail('m2', 't2', NOW - 1000);
  expect(page(db, ALL).conversationCount).toBe(before.conversationCount + 1);
});

const COUNTING = 'SELECT count(*) n FROM';

// Value: protects=Inbox's account counts cost no count statement when nothing changed; fails_when=a repeat counts again or differs from a fresh read; why_new=new behaviour; seam=none
it('answers repeated account counts without counting, equal to a fresh read', () => {
  mail('m1', 't1', NOW - 2000);
  const first = counts(reader);
  const counting = prepared(reader, COUNTING);
  expect(counts(reader)).toEqual(first);
  expect(counting()).toBe(0);
  expect(first).toEqual(fresh((c) => inboxAccountCounts(c, {})));
});

// Value: protects=counts follow commits and the filter, and a chat message stays counted as time passes (spec: A message arrives; A chat message ages out); fails_when=either is left out of the key, or time drops the message; why_new=new behaviour; seam=none
it('recounts after a commit and per filter, and keeps a chat message counted as time passes', () => {
  mail('m1', 't1', NOW - 2000);
  const before = counts(reader);
  mail('m2', 't2', NOW - 1000);
  expect(counts(reader)).toEqual(fresh((c) => inboxAccountCounts(c, {})));
  expect(counts(reader)).not.toEqual(before);
  expect(counts(reader, { unread: true })).toEqual(fresh((c) => inboxAccountCounts(c, { unread: true })));
  incomingChat('imessage', 'aging', 100);
  // Counts take no clock: an unopened chat message after its start stays counted however old it is.
  const chat = () => counts(reader, { unread: true }).find((c) => c.source === 'imessage')?.count;
  expect(chat()).toBe(1);
  expect(chat()).toEqual(
    fresh((c) => inboxAccountCounts(c, { unread: true })).find((c) => c.source === 'imessage')?.count,
  );
});

const LATER = NOW + 60_000;

// Value: protects=a refresh a minute later with no window boundary crossed is a hit (D3: only the boundary carries time); fails_when=`now` itself leaks into the page's key, so every refresh regroups; why_new=final review F3; seam=none
it('answers a page repeated a minute later from memory when the chat window passed no message', () => {
  mail('m1', 't1', NOW - 2000);
  incomingChat('imessage', 'recent', NOW - 60_000);
  for (const request of [ALL, { ...ALL, unread: true }]) {
    page(reader, request, NOW);
    const grouping = prepared(reader, GROUPING);
    const later = page(reader, request, LATER);
    expect(grouping()).toBe(0);
    vi.restoreAllMocks();
    expect(later).toEqual(fresh((c) => listInboxConversations(c, request, LATER)));
  }
});

it('invalidates a memoized Prioritized WhatsApp page when a finite mute expires', async () => {
  const until = NOW + 60_000;
  const record = incomingChat('whatsapp', 'finite-mute', NOW - 1000);
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (contactProjectionStatus(db).pending === 0) break;
  }
  const contact = db
    .prepare(
      `SELECT h.contact_id id FROM source_participant_identifiers p
      JOIN contact_identity_holders h ON h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value
      WHERE p.record_id=? AND p.role='sender' AND p.self=0 LIMIT 1`,
    )
    .get(record.id) as { id: string };
  setContactAttention(db, contact.id, 'always', NOW);
  setChatConversationStar(db, inboxConversationOfRecord(db, record.id)!, true, NOW);
  db.prepare("UPDATE whatsapp_chats SET mute_state='until',mute_until=? WHERE account_id=?").run(
    until,
    record.account_id,
  );
  const request: InboxConversationRequest = {
    mode: 'prioritized',
    source: 'whatsapp',
    accountId: record.account_id,
    limit: 25,
  };
  const before = page(reader, request, until - 1);
  expect(before.conversationCount).toBe(0);
  expect(before.rows).toEqual([]);
  expect(before.nextChangeAt).toBe(until);
  const regrouped = prepared(reader, RANKED_GROUPING);
  expect(page(reader, request, until - 1)).toEqual(before);
  expect(regrouped()).toBe(0);

  const after = page(reader, request, until);
  expect(after.generation).not.toBe(before.generation);
  expect(after.conversationCount).toBe(1);
  expect(after.rows[0]?.targetAttention?.bucket).toBe('attention');
  expect(after.nextChangeAt).toBeUndefined();
  expect(after).toEqual(fresh((c) => listInboxConversations(c, request, until)));
  expect(regrouped()).toBeGreaterThan(0);
  vi.restoreAllMocks();
  const stable = prepared(reader, RANKED_GROUPING);
  expect(page(reader, request, until + 1)).toEqual(after);
  expect(stable()).toBe(0);
});

// Value: protects=account counts a minute later with no window boundary crossed are a hit (D3); fails_when=`now` itself leaks into the counts' key, so every refresh recounts; why_new=final review F3; seam=none
it('answers account counts repeated a minute later from memory when the chat window passed no message', () => {
  mail('m1', 't1', NOW - 2000);
  incomingChat('whatsapp', 'recent', NOW - 60_000);
  for (const filter of [{}, { unread: true }]) {
    counts(reader, filter);
    const counting = prepared(reader, COUNTING);
    const later = counts(reader, filter);
    expect(counting()).toBe(0);
    vi.restoreAllMocks();
    expect(later).toEqual(fresh((c) => inboxAccountCounts(c, filter)));
  }
});

const withFile = (key: string, thread: string, timestamp: number) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.threadId = thread;
      p.timestamp = timestamp;
      p.attachments = [
        {
          partKey: '2',
          attachmentId: `att-${key}`,
          filename: 'report.pdf',
          mimeType: 'application/pdf',
          disposition: 'attachment; filename="report.pdf"',
          contentId: null,
          size: 10,
          bodyFormat: null,
          charset: null,
          inlineData: null,
        },
      ];
    },
  });

// Value: protects=the Attachments filter's set (a walk of each source's attachment rows) is read once per committed
// state, so page 2, the other Prioritized bucket and the list head reuse it, and a commit reads it again;
// fails_when=each request walks the attachment tables again, or a file added by a commit is missed;
// why_new=9.1 (harmonize-inbox-view-controls) performance ruling; seam=none
it('reads the Attachments set once per committed state', () => {
  for (let n = 0; n < 3; n++) withFile(`f${n}`, `t${n}`, NOW - 1000 * (n + 1));
  mail('plain', 't-plain', NOW - 500);
  const sets = prepared(reader, 'SELECT DISTINCT m.account_id account,');
  const first = page(reader, { ...ALL, limit: 2, attachments: true });
  expect(sets()).toBe(1);
  expect(first.rows.map((r) => r.conversation.identity.id)).toEqual(['t0', 't1']);
  const second = page(reader, { ...ALL, limit: 2, attachments: true, cursor: first.nextCursor! });
  expect(second.rows.map((r) => r.conversation.identity.id)).toEqual(['t2']);
  page(reader, { mode: 'prioritized', bucket: 'muted', unread: false, limit: 25, attachments: true });
  expect(sets()).toBe(1);
  withFile('new', 't-new', NOW - 100);
  const after = page(reader, { ...ALL, attachments: true });
  expect(sets()).toBe(2);
  expect(after.rows.map((r) => r.conversation.identity.id)).toEqual(['t-new', 't0', 't1', 't2']);
  expect(after).toEqual(fresh((c) => listInboxConversations(c, { ...ALL, attachments: true }, NOW)));
});
