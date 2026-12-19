import { afterEach, beforeEach, it, expect } from 'vitest';
import { open, type Db } from '../index';
import { TeamsStore } from './store';
import { teamsAccountId } from './teamsSourceAccounts';
import { reconcileTeamsReadPositions, type TeamsReadPass } from './teamsReadPositions';
import { inboxReadBounds } from '../../shared/web/inboxDateRange';
import { readStateParams, unreadWalks, unreadWhere, setRecordRead } from '../inbox/recordReadState';
import { expireChatReads } from '../inbox/chatReadObservations';
import { readChatHistory } from '../chat/chatConversations';
import { listRecords } from '../recordListing';
import { indexAll } from '../rag/testing';
import { connectTeamsAccount } from './teamsSourceAccounts';
import { vi } from 'vitest';

const now = Date.parse('2026-12-18T12:00:00Z');
const key = 'test',
  chat = '19:test',
  latest = now - 1;
let db: Db, store: TeamsStore, account: string;
function row(t: number) {
  return {
    id: String(t),
    conversation: chat,
    author: '8:other',
    body: 'kept',
    sentAt: t,
    revision: now,
    parent: null,
    deleted: false,
    mentions: [],
    files: [],
    reactions: [],
  };
}
function pass(through: number, observedAt = now): TeamsReadPass {
  return {
    accountKey: key,
    selected: [chat],
    positions: new Map([[chat, { id: chat, through, latest }]]),
    flags: [],
    observedAt,
    now: () => now,
    current: () => true,
  };
}
function unread(time = now) {
  const params = readStateParams(account, time);
  const rows = db
    .prepare(
      'SELECT m.message FROM teams_messages m WHERE m.account_id=@account AND ' +
        unreadWhere('teams') +
        ' ORDER BY m.timestamp',
    )
    .pluck()
    .all(params);
  const walks = unreadWalks('teams', { from: true })
    .map((w) => 'SELECT m.message FROM teams_messages m WHERE ' + w.where)
    .join(' UNION ');
  expect(
    db
      .prepare(walks)
      .pluck()
      .all({ ...params, from: params.readFrom })
      .sort(),
  ).toEqual(rows);
  return rows;
}
beforeEach(() => {
  db = open(':memory:');
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(key, 'test@example.org', 'tenant');
  store = new TeamsStore(db, key);
  store.commit({
    accountKey: key,
    stream: 'test',
    previous: null,
    next: '1',
    conversations: [{ id: chat, name: 'Test', kind: 'direct' }],
    messages: [row(latest), row(latest - 1)],
  });
  account = teamsAccountId(db, key)!;
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

it('keeps Chat and Ask aligned with the same observed message in a quiet conversation', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  connectTeamsAccount(db, key);
  await indexAll(db);
  const ref = { source: 'teams' as const, accountId: account, nativeConversationId: chat };
  const history = () => readChatHistory(db, { conversation: ref }, now);
  const listed = () => listRecords(db, { sources: ['teams'], unread: true, limit: 25 }).records.map((r) => r.recordId);
  reconcileTeamsReadPositions(db, pass(latest - 1));
  const incoming = history().messages.filter((m) => m.unread);
  expect(incoming.map((m) => m.nativeId)).toEqual([String(latest)]);
  expect(history().conversation.unread).toBe(1);
  expect(listed()).toEqual([incoming[0]!.id]);
  reconcileTeamsReadPositions(db, pass(latest, now + 1));
  expect(history().conversation.unread).toBe(0);
  expect(listed()).toEqual([]);
});

it('reconciles stored rows without changing content and rejects stale or unproven reversals', () => {
  const content = () => db.prepare('SELECT payload,revision FROM teams_messages').all();
  const before = content();
  expect(reconcileTeamsReadPositions(db, pass(latest - 1))).toBe(2);
  expect(unread()).toEqual([String(latest)]);
  reconcileTeamsReadPositions(db, pass(latest, now - 1));
  expect(unread()).toEqual([String(latest)]);
  reconcileTeamsReadPositions(db, pass(latest, now + 1));
  expect(unread()).toEqual([]);
  reconcileTeamsReadPositions(db, pass(latest - 2, now + 2));
  expect(unread()).toEqual([]);
  expect(content()).toEqual(before);
  const marked = pass(latest - 1, now + 3);
  marked.positions = new Map([[chat, { id: chat, through: latest - 1, latest, marked: latest }]]);
  reconcileTeamsReadPositions(db, marked);
  expect(unread()).toEqual([String(latest)]);
  reconcileTeamsReadPositions(db, pass(latest, now + 4));
  expect(unread()).toEqual([]);
});
it('uses explicit evidence, respects local choices and expires at local midnight', () => {
  const p = pass(latest);
  p.flags = [{ conversation: chat, id: String(latest), read: false, author: '8:other', sentAt: latest }];
  reconcileTeamsReadPositions(db, p);
  expect(unread()).toEqual([String(latest)]);
  const id = db.prepare('SELECT record_id FROM teams_messages WHERE timestamp=?').pluck().get(latest) as string;
  expect(setRecordRead(db, id, true, now)).toBe(true);
  expect(unread()).toEqual([]);
  expect(setRecordRead(db, id, false, now)).toBe(true);
  reconcileTeamsReadPositions(db, { ...pass(latest), observedAt: now + 1 });
  expect(unread()).toEqual([String(latest)]);
  const later = new Date(now);
  later.setDate(later.getDate() + 30);
  expect(unread(+later)).toEqual([]);
  expireChatReads(db, account, +later);
  expect(db.prepare('SELECT * FROM chat_read_observations').all()).toHaveLength(0);
  expect(reconcileTeamsReadPositions(db, { ...p, now: () => +later })).toBe(0);
});
it('excludes foreign, cancelled, inaccessible, deleted, outgoing and expired records', () => {
  const p = pass(latest - 3);
  expect(reconcileTeamsReadPositions(db, { ...p, selected: ['other'] })).toBe(0);
  expect(reconcileTeamsReadPositions(db, { ...p, current: () => false })).toBe(0);
  expect(reconcileTeamsReadPositions(db, { ...p, accountKey: 'other' })).toBe(0);
  db.prepare('UPDATE teams_conversations SET accessible=0').run();
  expect(reconcileTeamsReadPositions(db, p)).toBe(0);
  db.prepare('UPDATE teams_conversations SET accessible=1').run();
  db.prepare("UPDATE teams_messages SET direction='outgoing' WHERE timestamp=?").run(latest);
  db.prepare('UPDATE teams_messages SET payload=NULL WHERE timestamp=?').run(latest - 1);
  expect(reconcileTeamsReadPositions(db, p)).toBe(0);
});
it('covers the active boundary and multiple batches despite an interrupted pass', () => {
  const { from } = inboxReadBounds(now);
  store.commit({
    accountKey: key,
    stream: 'test',
    previous: '1',
    next: '2',
    conversations: [],
    messages: Array.from({ length: 500 }, (_, i) => row(from + i - 1)),
  });
  const p = pass(from - 2);
  let checks = 0;
  reconcileTeamsReadPositions(db, { ...p, current: () => ++checks < 3 });
  expect(unread()).toHaveLength(0);
  reconcileTeamsReadPositions(db, { ...p, observedAt: now + 1 });
  const first = unread();
  expect(first).toHaveLength(260);
  // The continuation is a keyset, independent of content progress and the cursor row's survival.
  db.prepare('UPDATE teams_messages SET payload=NULL WHERE message=?').run(first[0]);
  const arrivals = Array.from({ length: 10 }, (_, i) => row(now + i));
  store.commit({
    accountKey: key,
    stream: 'test',
    previous: '2',
    next: '3',
    conversations: [],
    messages: arrivals,
  });
  const next = pass(from - 2, now + 12);
  next.now = () => now + 12;
  next.positions = new Map([[chat, { id: chat, through: from - 2, latest: now + 9 }]]);
  reconcileTeamsReadPositions(db, next);
  expect(unread(now + 12).slice(-10)).toEqual(arrivals.map((m) => m.id));
  expect(unread(now + 12)).toHaveLength(510);
  expect(store.checkpoint('test')).toBe('3');
  expect(unread()[0]).toBe(String(from));
});

it('applies a fresh individual flag even if the older scan has not reached it', () => {
  store.commit({
    accountKey: key,
    stream: 'test',
    previous: '1',
    next: '2',
    conversations: [],
    messages: Array.from({ length: 270 }, (_, i) => row(latest - 2 - i)),
  });
  const sentAt = latest - 271;
  const p = pass(latest);
  p.flags = [{ conversation: chat, id: String(sentAt), sentAt, read: false, author: '8:other' }];
  reconcileTeamsReadPositions(db, p);
  expect(unread()).toEqual([String(sentAt)]);
});
