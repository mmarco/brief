import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { answerRead, type ReaderPort } from '../workers/reader-protocol';
import { createInboxIpc, createReplyConfirmedMarker, type InboxIpcDeps } from './inbox';
import { getInboxNavigation } from '../../db/inbox/inboxNavigation';
import { inboxConversationOfRecord } from '../../db/inbox/inboxConversations';
import { runChatReadWorker } from '../workers/chatReadWorker';
import { snapshotChatReadJob } from '../../db/chat/chatReadJobs';
import type { ChatMarkReadRequest } from '../workers/backfill-protocol';
import type { BackfillClient } from '../workers/backfill-client';
import type { ChatReadJob } from '../../shared/web/chat';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { MessageStarSync } from '../stars/messageStarSync';

const NOW = Date.UTC(2026, 9, 12, 12);
let db: Db;
beforeEach(() => {
  // The simulated reader also uses the fixture clock for unread eligibility.
  // Leave timers real so background job progress and waitFor keep running.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  db = open(':memory:');
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
});
const e = {} as never;
type Action = Parameters<BackfillClient['chatMarkRead']>[0];

function harness(over: Partial<InboxIpcDeps> & { during?: (name: string, call: number) => void } = {}) {
  const send = vi.fn(),
    announceSourceChange = vi.fn(),
    reads: string[] = [];
  const reader: ReaderPort = {
    read: async (name, ...args) => {
      reads.push(name);
      const reply = answerRead(db, { id: 1, type: 'read', name, args });
      over.during?.(name, reads.filter((n) => n === name).length);
      if (reply.type === 'error') throw new Error(reply.code);
      return structuredClone(reply.value) as never;
    },
  };
  // The real job, in-process: the worker's own snapshot and steps over this database.
  const chatMarkRead = vi.fn((action: Action, progress: (job: ChatReadJob) => void) =>
    runChatReadWorker(
      db,
      {
        id: 1,
        type: 'chat-mark-read',
        paths: { dbPath: '/unused', stateDir: '/unused' },
        ...action,
      } as ChatMarkReadRequest,
      {
        signal: new AbortController().signal,
        progress,
        now: () => NOW,
        yield: async () => {},
      },
    ),
  );
  const ipc = createInboxIpc({
    db: () => db,
    reader: () => reader,
    send,
    announceSourceChange,
    now: () => NOW,
    backfill: () => ({ chatMarkRead }),
    messageStars: { enqueue: vi.fn(), granted: () => true },
    ...over,
  });
  return { ipc, send, announceSourceChange, reads, chatMarkRead };
}
const chat = (id: string, account?: string) =>
  seedRecord(db, 'imessage', id, {
    ...(account ? { accountKey: account } : {}),
    edit: (p) => {
      p.timestamp = NOW - 60_000;
    },
  });
const refOf = (recordId: string): InboxConversationRef => inboxConversationOfRecord(db, recordId)!;
const removing = (accountId: string) =>
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(accountId);
const readIds = () =>
  db.prepare('SELECT record_id FROM record_read_state WHERE read=1 ORDER BY record_id').pluck().all();

it('saves the navigation through writeWithoutHolding, announces it, and a refused write keeps the prior value', async () => {
  const { ipc, send } = harness();
  const next = {
    choice: { kind: 'group', group: 'email' },
    filtersShown: false,
    filtersRowShown: true,
    sort: 'newest',
  } as const;
  const saved = await ipc.setInboxNavigation(e, next);
  expect(saved).toEqual(next);
  expect(await ipc.inboxNavigation()).toEqual(saved);
  expect(send).toHaveBeenLastCalledWith('onInboxLocalChanged', {
    sequence: 1,
    kind: 'inbox-navigation',
    accountIds: [],
  });
  db.exec(
    "CREATE TRIGGER refuse_nav BEFORE UPDATE ON inbox_navigation_state BEGIN SELECT RAISE(ABORT,'owned-test-refusal'); END",
  );
  await expect(ipc.setInboxNavigation(e, { ...next, choice: { kind: 'all' } })).rejects.toThrow(/^owned-test-refusal$/);
  expect(getInboxNavigation(db)).toEqual(saved);
  expect(send).toHaveBeenCalledTimes(1);
});

it('passes an unreadable saved choice to the window as its notice', async () => {
  db.prepare(
    "INSERT INTO inbox_navigation_state(id,choice_json,filters_shown,updated_at) VALUES(1,'{not json',0,1) ON CONFLICT(id) DO UPDATE SET choice_json=excluded.choice_json,filters_shown=0",
  ).run();
  const { ipc } = harness();
  expect(await ipc.inboxNavigation()).toEqual({
    choice: { kind: 'all' },
    filtersShown: false,
    filtersRowShown: true,
    sort: 'newest',
    notice: 'unreadable',
  });
});

it('keeps a closed Filters row and the sort across a relaunch (harmonize-inbox-view-controls D2, D3)', async () => {
  const next = { choice: { kind: 'all' }, filtersShown: true, filtersRowShown: false, sort: 'oldest' } as const;
  await harness().ipc.setInboxNavigation(e, next);
  expect(await harness().ipc.inboxNavigation()).toEqual(next);
  await expect(harness().ipc.setInboxNavigation(e, { ...next, sort: 'relevance' as never })).rejects.toThrow();
});

// Value: protects=a row's Mark as read on a mail thread is one main write that reads every unread qualifying message,
// announces the account's change, and refuses a malformed or chat conversation (harmonize-inbox-view-controls D7);
// fails_when=the renderer must mark message by message, the lists are not told, or a chat ref writes; why_new=5.1
it('marks a mail thread read through one write, announcing the account, and refuses a chat or malformed ref', async () => {
  const { ipc, announceSourceChange } = harness();
  const mail = (key: string) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'thread';
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
  const first = mail('m1');
  mail('m2');
  const ref = refOf(first.id);
  expect(await ipc.markInboxConversationRead(e, ref, undefined)).toEqual({ marked: 2 });
  expect(readIds()).toHaveLength(2);
  expect(announceSourceChange).toHaveBeenCalledWith(ref.accountId);
  await expect(ipc.markInboxConversationRead(e, refOf(chat('c1').id), undefined)).rejects.toThrow();
  await expect(ipc.markInboxConversationRead(e, { source: 'gmail' } as never, undefined)).rejects.toThrow();
  // A Starred row reads under Starred's eligibility: an archived starred unread message (final review Important 2).
  const archived = seedRecord(db, 'gmail', 'archived', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 'archived-thread';
        p.labels = ['STARRED', 'UNREAD'];
      }
    },
  });
  expect(await ipc.markInboxConversationRead(e, refOf(archived.id), 'starred')).toEqual({ marked: 1 });
});

it('stars a chat conversation as its local favorite and an Apple Mail thread in inbox_mail_stars, announcing stars', async () => {
  const message = chat('m1');
  const { ipc, send } = harness();
  const conversation = refOf(message.id);
  expect(conversation.identity.kind).toBe('native');
  await ipc.setInboxStar(e, { conversation, starred: true });
  expect(db.prepare("SELECT count(*) FROM chat_favorites WHERE kind='conversation'").pluck().get()).toBe(1);
  expect(send).toHaveBeenLastCalledWith('onInboxLocalChanged', {
    sequence: 1,
    kind: 'stars',
    accountIds: [message.account_id],
  });
  await ipc.setInboxStar(e, { conversation, starred: false });
  expect(db.prepare('SELECT count(*) FROM chat_favorites').pluck().get()).toBe(0);
  const mail = seedRecord(db, 'apple-mail', 'g1');
  await ipc.setInboxStar(e, {
    conversation: { source: 'apple-mail', accountId: mail.account_id, identity: { kind: 'record', id: mail.id } },
    starred: true,
  });
  expect(db.prepare('SELECT source,identity_kind FROM inbox_mail_stars').all()).toEqual([
    { source: 'apple-mail', identity_kind: 'record' },
  ]);
  expect(send).toHaveBeenLastCalledWith('onInboxLocalChanged', {
    sequence: 3,
    kind: 'stars',
    accountIds: [mail.account_id],
  });
});

it('refuses a chat record singleton and a missing mail thread with codes, writing and announcing nothing', async () => {
  const message = chat('m1'),
    mail = seedRecord(db, 'gmail', 'g1');
  const { ipc, send } = harness();
  // The chat path throws a plain Error, the mail path a SourceContractError: both reach the window as their code.
  await expect(
    ipc.setInboxStar(e, {
      conversation: { source: 'imessage', accountId: message.account_id, identity: { kind: 'record', id: message.id } },
      starred: true,
    }),
  ).rejects.toThrow(/^inbox-star-unsupported$/);
  await expect(
    ipc.setInboxStar(e, {
      conversation: { source: 'gmail', accountId: mail.account_id, identity: { kind: 'native', id: 'no-such-thread' } },
      starred: true,
    }),
  ).rejects.toThrow(/^inbox-star-target-missing$/);
  // A conversation naming another source's account is refused before any write.
  await expect(
    ipc.setInboxStar(e, {
      conversation: { source: 'gmail', accountId: message.account_id, identity: { kind: 'native', id: 't' } },
      starred: true,
    }),
  ).rejects.toThrow(/^account-mismatch$/);
  expect(db.prepare('SELECT count(*) FROM chat_favorites').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM inbox_mail_stars').pluck().get()).toBe(0);
  expect(send).not.toHaveBeenCalled();
});

it('refuses a star on a chat or mail account being deleted and writes nothing', async () => {
  const message = chat('m1'),
    mail = seedRecord(db, 'gmail', 'g1');
  const conversation = refOf(message.id);
  removing(message.account_id);
  removing(mail.account_id);
  const { ipc, send } = harness();
  await expect(ipc.setInboxStar(e, { conversation, starred: true })).rejects.toThrow(/^inbox-account-removing$/);
  await expect(ipc.setInboxStar(e, { conversation, starred: false })).rejects.toThrow(/^inbox-account-removing$/);
  await expect(
    ipc.setInboxStar(e, {
      conversation: { source: 'gmail', accountId: mail.account_id, identity: { kind: 'record', id: mail.id } },
      starred: true,
    }),
  ).rejects.toThrow(/^inbox-account-removing$/);
  expect(db.prepare('SELECT count(*) FROM chat_favorites').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM inbox_mail_stars').pluck().get()).toBe(0);
  expect(send).not.toHaveBeenCalled();
});

/** A Gmail message of a connected account in thread `thread` (a disconnected account never dispatches). */
const gmailIn = (key: string, thread: string, labels: string[], timestamp: number) => {
  const record = seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = labels;
        p.timestamp = timestamp;
        p.threadId = thread;
      }
    },
  });
  setSourceEnabled(db, record.account_id, true);
  return record;
};
/** The real dispatch owner with a recording Gmail writer; `granted` is the account's star-sync grant. */
const starSync = (granted = true) => {
  const writes: Array<{ recordId: string; starred: boolean }> = [];
  const sync = new MessageStarSync({
    db: () => db,
    writers: {
      gmail: {
        write: async (target, starred) => {
          writes.push({ recordId: target.recordId, starred });
          return { ok: true };
        },
      },
    },
    granted: () => granted,
    announce: () => {},
    now: () => NOW,
  });
  const enqueue = vi.spyOn(sync, 'enqueue');
  return { sync, writes, enqueue };
};
const starRow = (id: string) =>
  db.prepare('SELECT starred,sync,failure FROM message_stars WHERE record_id=?').get(id) as
    { starred: number; sync: string; failure: string | null } | undefined;

// Value: protects=Remove star on a Gmail thread sends one unstar write per provider-starred message after the commit,
// through MessageStarSync only (inbox-filters "Remove a Gmail star from the row"); fails_when=setInboxStar removes only
// the Brief thread star or dispatches inside its transaction; why_new=unify-inbox-stars 3.2; seam=writer
it('Remove star on a Gmail thread sends one provider write for each starred message', async () => {
  const a = gmailIn('a', 'T1', ['STARRED', 'INBOX'], 100);
  const b = gmailIn('b', 'T1', ['STARRED', 'INBOX'], 200);
  const c = gmailIn('c', 'T1', ['INBOX'], 300);
  const { sync, writes } = starSync();
  const { ipc, send } = harness({ messageStars: sync });
  const conversation = {
    source: 'gmail' as const,
    accountId: a.account_id,
    identity: { kind: 'native' as const, id: 'T1' },
  };
  await ipc.setInboxStar(e, { conversation, starred: false });
  expect(send).toHaveBeenLastCalledWith('onInboxLocalChanged', {
    sequence: 1,
    kind: 'stars',
    accountIds: [a.account_id],
  });
  await sync.idle();
  expect(writes.sort((x, y) => x.recordId.localeCompare(y.recordId))).toEqual([
    { recordId: a.id, starred: false },
    { recordId: b.id, starred: false },
  ]);
  for (const id of [a.id, b.id]) expect(starRow(id)).toEqual({ starred: 0, sync: 'synced', failure: null });
  // Star again: one write, for the latest held message only.
  await ipc.setInboxStar(e, { conversation, starred: true });
  await sync.idle();
  expect(writes.slice(2)).toEqual([{ recordId: c.id, starred: true }]);
});

// Value: protects=Star and Remove star on a threadless Gmail message (record identity) go through message-stars, one
// provider write each, and leave no Brief mail star (review Minor 6, the Gmail case the Apple Mail test replaced);
// fails_when=the record identity takes the inbox_mail_stars path or names another message; why_new=unify-inbox-stars
// fix round 1; seam=writer
it('stars and unstars a threadless Gmail message through one provider write each', async () => {
  const lone = seedRecord(db, 'gmail', 'lone', {
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = null;
    },
  });
  setSourceEnabled(db, lone.account_id, true);
  gmailIn('other', 'T2', ['INBOX'], 500);
  const { sync, writes } = starSync();
  const { ipc } = harness({ messageStars: sync });
  const conversation = {
    source: 'gmail' as const,
    accountId: lone.account_id,
    identity: { kind: 'record' as const, id: lone.id },
  };
  await ipc.setInboxStar(e, { conversation, starred: true });
  await sync.idle();
  await ipc.setInboxStar(e, { conversation, starred: false });
  await sync.idle();
  expect(writes).toEqual([
    { recordId: lone.id, starred: true },
    { recordId: lone.id, starred: false },
  ]);
  expect(starRow(lone.id)).toEqual({ starred: 0, sync: 'synced', failure: null });
  expect(db.prepare('SELECT count(*) FROM inbox_mail_stars').pluck().get()).toBe(0);
});

// Value: protects=no provider write for a local source or an account without the star-sync grant; the choice stays Not
// synced with its reason (inbox-filters "No star-sync consent"); fails_when=setInboxStar enqueues every row or ignores
// the grant; why_new=unify-inbox-stars 3.2; seam=writer
it('sends nothing for Apple Mail or an account without the star-sync grant', async () => {
  const flagged = seedRecord(db, 'apple-mail', 'am', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.flagged = true;
        p.threadId = 'th-a';
      }
    },
  });
  const g = gmailIn('g', 'T1', ['STARRED', 'INBOX'], 100);
  const { sync, writes, enqueue } = starSync(false);
  const { ipc } = harness({ messageStars: sync });
  await ipc.setInboxStar(e, {
    conversation: { source: 'apple-mail', accountId: flagged.account_id, identity: { kind: 'native', id: 'th-a' } },
    starred: false,
  });
  expect(starRow(flagged.id)).toEqual({ starred: 0, sync: 'local', failure: null });
  await ipc.setInboxStar(e, {
    conversation: { source: 'gmail', accountId: g.account_id, identity: { kind: 'native', id: 'T1' } },
    starred: false,
  });
  await sync.idle();
  expect(starRow(g.id)).toEqual({ starred: 0, sync: 'not-synced', failure: 'consent' });
  expect([enqueue.mock.calls, writes]).toEqual([[], []]);
});

// Value: protects=a removing account still refuses Remove star on a provider-starred Gmail thread, writing and
// dispatching nothing (inbox-filters); fails_when=the fan-out runs before the account check; why_new=unify-inbox-stars
// 3.2; seam=writer
it('refuses Remove star on a Gmail thread of a removing account, writing and dispatching nothing', async () => {
  const g = gmailIn('g', 'T1', ['STARRED', 'INBOX'], 100);
  removing(g.account_id);
  const { sync, enqueue } = starSync();
  const { ipc, send } = harness({ messageStars: sync });
  await expect(
    ipc.setInboxStar(e, {
      conversation: { source: 'gmail', accountId: g.account_id, identity: { kind: 'native', id: 'T1' } },
      starred: false,
    }),
  ).rejects.toThrow(/^inbox-account-removing$/);
  expect([starRow(g.id), enqueue.mock.calls, send.mock.calls]).toEqual([undefined, [], []]);
});

it('answers the filtered lists through the reader for the source choice', async () => {
  const message = chat('m1');
  const { ipc, reads } = harness();
  await ipc.setInboxStar(e, { conversation: refOf(message.id), starred: true });
  const starred = await ipc.inboxStarred(e, { choice: { kind: 'group', group: 'messaging' }, limit: 25 });
  expect(starred.rows.map((r) => r.conversation)).toEqual([refOf(message.id)]);
  expect((await ipc.inboxStarred(e, { choice: { kind: 'group', group: 'email' }, limit: 25 })).rows).toEqual([]);
  expect(await ipc.inboxDrafts(e, { choice: { kind: 'all' }, limit: 25 })).toMatchObject({ rows: [], next: null });
  expect(await ipc.inboxSent(e, { choice: { kind: 'all' } })).toMatchObject({ next: null });
  expect(reads).toEqual(['listInboxStarred', 'listInboxStarred', 'listInboxDrafts', 'listInboxSent']);
});

it('lists attention conversations through the fenced reader and writes an exact target override', async () => {
  const message = chat('attention-target');
  const { ipc, reads, send, announceSourceChange } = harness();
  const request = { source: 'imessage' as const, accountId: message.account_id, limit: 50 };
  const page = await ipc.listAttentionConversations(e, request);
  expect(page.rows.map((row) => row.conversation)).toContainEqual(refOf(message.id));
  expect(reads).toContain('listAttentionConversations');
  const members = await ipc.listAttentionConversationMembers(e, { conversation: refOf(message.id), limit: 50 });
  expect(members).toMatchObject({ complete: false, rows: expect.any(Array) });
  expect(reads).toContain('listAttentionConversationMembers');
  await ipc.setConversationAttention(e, { conversation: refOf(message.id), level: 'never' });
  expect(send).toHaveBeenLastCalledWith(
    'onInboxLocalChanged',
    expect.objectContaining({
      kind: 'attention-conversation',
      accountIds: [message.account_id],
    }),
  );
  // The source change reaches runtime's onAnyChange, which starts a priority matching pass (add-inbox-priorities D4).
  expect(announceSourceChange).toHaveBeenLastCalledWith(message.account_id);
  expect((await ipc.listAttentionConversations(e, request)).rows[0]?.attention.level).toBe('never');
  removing(message.account_id);
  await expect(ipc.listAttentionConversations(e, request)).rejects.toThrow('inbox-account-removing');
  await expect(ipc.setConversationAttention(e, { conversation: refOf(message.id), level: null })).rejects.toThrow(
    'inbox-account-removing',
  );
});

// Value: protects=Done for now and its Undo (spec "The user can mark a conversation done"): the write returns the
// value it replaced and announces; a failed write reports a code and announces nothing; fails_when=the handler
// announces before or without the write, or leaks a message; seam=createInboxIpc.setConversationDone.
it('writes a Done mark, returns the value it replaced and announces attention-done', async () => {
  const message = chat('done-target');
  const { ipc, send, announceSourceChange } = harness();
  const conversation = refOf(message.id);
  expect(await ipc.setConversationDone(e, { conversation, through: NOW })).toEqual({ replaced: null });
  expect(send).toHaveBeenLastCalledWith(
    'onInboxLocalChanged',
    expect.objectContaining({ kind: 'attention-done', accountIds: [message.account_id] }),
  );
  expect(announceSourceChange).toHaveBeenLastCalledWith(message.account_id);
  // Undo sends the replaced value back.
  expect(await ipc.setConversationDone(e, { conversation, through: null })).toEqual({ replaced: NOW });
  expect(db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
  // Database refusals reach the window as their codes, and nothing is announced.
  send.mockClear();
  announceSourceChange.mockClear();
  await expect(ipc.setConversationDone(e, { conversation, through: 1.5 })).rejects.toThrow('invalid-conversation-done');
  await expect(
    ipc.setConversationDone(e, {
      conversation: { ...conversation, identity: { kind: 'native', id: 'no-such-chat' } },
      through: NOW,
    }),
  ).rejects.toThrow('attention-conversation-missing');
  db.exec(
    "CREATE TRIGGER fail_done BEFORE INSERT ON inbox_conversation_done BEGIN SELECT RAISE(ABORT,'disk I/O error'); END",
  );
  await expect(ipc.setConversationDone(e, { conversation, through: NOW })).rejects.toThrow('reader-unavailable');
  expect(send).not.toHaveBeenCalled();
  expect(announceSourceChange).not.toHaveBeenCalled();
  db.exec('DROP TRIGGER fail_done');
  removing(message.account_id);
  await expect(ipc.setConversationDone(e, { conversation, through: NOW })).rejects.toThrow('inbox-account-removing');
});

// Value: protects=the Undo of a Done (add-inbox-priorities D8): main takes back the last Done, an earlier Done comes
// back with its own value, and the handler announces as Done does; fails_when=Undo writes `null` over an earlier mark,
// skips the write path, or announces a refusal; why_new=task 4.5; seam=createInboxIpc.undoConversationDone.
it('takes back the last Done, returns the mark now in force and announces attention-done', async () => {
  const message = chat('undo-target');
  const { ipc, send, announceSourceChange } = harness();
  const conversation = refOf(message.id);
  await ipc.setConversationDone(e, { conversation, through: NOW - 2000 });
  await ipc.setConversationDone(e, { conversation, through: NOW - 1000 });
  send.mockClear();
  announceSourceChange.mockClear();
  expect(await ipc.undoConversationDone(e, conversation)).toBe(NOW - 2000);
  expect(db.prepare('SELECT done_through FROM inbox_conversation_done').pluck().all()).toEqual([NOW - 2000]);
  expect(send).toHaveBeenLastCalledWith(
    'onInboxLocalChanged',
    expect.objectContaining({ kind: 'attention-done', accountIds: [message.account_id] }),
  );
  expect(announceSourceChange).toHaveBeenLastCalledWith(message.account_id);
  // One level: the next Undo removes the earlier mark too, as it had no mark before it.
  expect(await ipc.undoConversationDone(e, conversation)).toBeNull();
  expect(db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
  // Refusals reach the window as codes, unannounced.
  send.mockClear();
  announceSourceChange.mockClear();
  await expect(
    ipc.undoConversationDone(e, { ...conversation, identity: { kind: 'native', id: 'no-such-chat' } }),
  ).rejects.toThrow('attention-conversation-missing');
  removing(message.account_id);
  await expect(ipc.undoConversationDone(e, conversation)).rejects.toThrow('inbox-account-removing');
  expect(send).not.toHaveBeenCalled();
  expect(announceSourceChange).not.toHaveBeenCalled();
});

// Value: protects=the main wiring of a confirmed mail reply (fix round 1, M2 and I2): it marks only the attempt's own
// account, never past the dispatch time, and announces only a write; fails_when=a parent of another account is marked,
// or a mark is announced that was not written; seam=createReplyConfirmedMarker (runtime.ts wires it).
it('marks a confirmed reply for its own account only, capped at the dispatch time, and announces the write', async () => {
  const at = (key: string, timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.threadId = 'reply-thread';
        p.timestamp = timestamp;
      },
    });
  const parent = at('reply-parent', 100);
  at('reply-later', 300);
  const announce = vi.fn(),
    announceSourceChange = vi.fn();
  const mark = createReplyConfirmedMarker({ db: () => db, announce, announceSourceChange, now: () => NOW });
  await mark(parent.id, 200, 'another-account');
  expect(db.prepare('SELECT count(*) FROM inbox_conversation_answered').pluck().get()).toBe(0);
  expect(announce).not.toHaveBeenCalled();
  await mark(parent.id, 200, parent.account_id);
  expect(db.prepare('SELECT answered_through FROM inbox_conversation_answered').pluck().get()).toBe(200);
  // A reply is not Done (add-inbox-priorities D6).
  expect(db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
  expect(announce).toHaveBeenCalledWith('attention-done', [parent.account_id]);
  expect(announceSourceChange).toHaveBeenCalledWith(parent.account_id);
  // The same confirmation again writes nothing and announces nothing.
  announce.mockClear();
  await mark(parent.id, 200, parent.account_id);
  expect(announce).not.toHaveBeenCalled();
});

it('refuses a list whose account started removal while the reader answered', async () => {
  const message = chat('m1');
  const { ipc } = harness({ during: () => removing(message.account_id) });
  await expect(ipc.inboxSent(e, { choice: { kind: 'group', group: 'messaging' }, limit: 25 })).rejects.toThrow(
    /^inbox-account-removing$/,
  );
  // An account outside the choice never fences it.
  const other = harness({ during: () => removing(message.account_id) });
  db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(message.account_id);
  await expect(other.ipc.inboxSent(e, { choice: { kind: 'group', group: 'email' }, limit: 25 })).resolves.toMatchObject(
    { rows: [] },
  );
});

it('drops, never fails on, a removing account in the counts', async () => {
  const keep = chat('a', 'keep'),
    gone = chat('b', 'gone');
  const { ipc } = harness({ during: () => removing(gone.account_id) });
  const rows = await ipc.inboxFilterCounts();
  expect(rows.map((r) => r.accountId)).toEqual([keep.account_id]);
  expect(rows[0]).toMatchObject({ source: 'imessage', unread: 1 });
});

// Value: protects=the reader answers the Favorites choice with its own filtered total, while the sidebar counts ignore
// it (inbox-filters "The People filter narrows the list to one Contact or to Favorites": not the sidebar count);
// fails_when=the reader refuses `favorites`, answers the unfiltered list for no Favorites, or the counts take the
// choice; why_new=compact-inbox-density-and-controls 3.2 (inboxGroupCounts has no IPC of its own: the list head reads the
// page's totals)
it('answers the Favorites choice through the reader and leaves the sidebar counts unchanged', async () => {
  chat('m1');
  const { ipc } = harness();
  const counts = await ipc.inboxFilterCounts();
  const list = (request: object) =>
    answerRead(db, { id: 1, type: 'read', name: 'listInboxConversations', args: [request] });
  expect(list({ limit: 25 })).toMatchObject({ type: 'result', value: { conversationCount: 1 } });
  expect(list({ limit: 25, favorites: true })).toMatchObject({
    type: 'result',
    value: { rows: [], conversationCount: 0, messageCount: 0 },
  });
  expect(await ipc.inboxFilterCounts()).toEqual(counts);
});

it('marks the unread snapshot read in Brief only, reports progress and announces each account', async () => {
  const first = chat('m1'),
    second = chat('m2'),
    elsewhere = chat('x1', 'elsewhere');
  const { ipc, send, announceSourceChange, reads, chatMarkRead } = harness();
  const job = await ipc.startInboxMarkAllRead(e, {
    choice: { kind: 'source', source: 'imessage', accountId: first.account_id },
  });
  expect(job.total).toBe(2);
  expect(reads).toEqual(['inboxUnreadSnapshot']);
  expect(chatMarkRead.mock.calls[0]![0]).toEqual({
    action: 'start-inbox',
    choice: { kind: 'source', source: 'imessage', accountId: first.account_id },
    accountIds: [first.account_id],
    recordIds: [first.id, second.id].sort(),
  });
  await vi.waitFor(() =>
    expect(send).toHaveBeenLastCalledWith(
      'onInboxLocalChanged',
      expect.objectContaining({
        kind: 'inbox-mark-all-read',
        accountIds: [first.account_id],
        readJob: expect.objectContaining({ state: 'complete', processed: 2 }),
      }),
    ),
  );
  expect(readIds()).toEqual([first.id, second.id].sort());
  expect(readIds()).not.toContain(elsewhere.id);
  expect(announceSourceChange).toHaveBeenCalledWith(first.account_id);
  expect(announceSourceChange).not.toHaveBeenCalledWith(elsewhere.account_id);
});

it('refuses, retryably, a snapshot that changed between pages: one attempt, no job, nothing marked', async () => {
  // 501 unread records make two snapshot pages (500 each at most).
  const ids = db.transaction(() => Array.from({ length: 501 }, (_, i) => chat(`s-${String(i).padStart(3, '0')}`).id))();
  // Removing the snapshot's newest record (its watermark) after page 1 makes page 2 `inbox-snapshot-changed`; a
  // message arriving then must not join a set taken after the click, so nothing restarts.
  let removed: string | null = null;
  const changed = harness({
    during: (name, call) => {
      if (name !== 'inboxUnreadSnapshot' || call !== 1) return;
      removed = db.prepare('SELECT id FROM source_records ORDER BY rowid DESC LIMIT 1').pluck().get() as string;
      db.prepare('DELETE FROM imessage_messages WHERE record_id=?').run(removed);
      db.prepare('DELETE FROM source_records WHERE id=?').run(removed);
      chat('arrived-after-click');
    },
  });
  await expect(changed.ipc.startInboxMarkAllRead(e, { choice: { kind: 'all' } })).rejects.toThrow(
    /^inbox-changed-retry$/,
  );
  expect(removed).toBe(ids.at(-1));
  // Page 1, then the refused page 2: one attempt.
  expect(changed.reads).toEqual(['inboxUnreadSnapshot', 'inboxUnreadSnapshot']);
  expect(changed.chatMarkRead).not.toHaveBeenCalled();
  expect(db.prepare('SELECT count(*) FROM chat_mark_read_jobs').pluck().get()).toBe(0);
  expect(readIds()).toEqual([]);
  expect(changed.send).not.toHaveBeenCalled();

  // A fresh invocation is a new click: it takes everything unread now, the later arrival included.
  const fresh = harness();
  const job = await fresh.ipc.startInboxMarkAllRead(e, { choice: { kind: 'all' } });
  expect(job.total).toBe(501);
  await vi.waitFor(() => expect(readIds()).toHaveLength(501));
  expect(readIds()).toContain('imessage:arrived-after-click');
});

it('refuses, retryably, a snapshot whose account started removal while it was read', async () => {
  const keep = chat('a', 'keep'),
    gone = chat('b', 'gone');
  const { ipc, reads, chatMarkRead } = harness({
    during: (name) => {
      if (name === 'inboxUnreadSnapshot') removing(gone.account_id);
    },
  });
  await expect(ipc.startInboxMarkAllRead(e, { choice: { kind: 'all' } })).rejects.toThrow(/^inbox-changed-retry$/);
  expect(reads).toEqual(['inboxUnreadSnapshot']);
  expect(chatMarkRead).not.toHaveBeenCalled();
  expect(db.prepare('SELECT count(*) FROM chat_mark_read_jobs').pluck().get()).toBe(0);
  expect(readIds()).toEqual([]);
  // Retried, the removing account is outside the choice's visible accounts and the rest is marked.
  const retried = await harness().ipc.startInboxMarkAllRead(e, { choice: { kind: 'all' } });
  expect(retried.total).toBe(1);
  await vi.waitFor(() => expect(readIds()).toEqual([keep.id]));
});

it('cancel refuses a job that is not an Inbox Mark all read', async () => {
  chat('m1');
  const chatJob = snapshotChatReadJob(db, { sources: ['imessage'], accountIds: [] }, NOW);
  expect(chatJob.state).toBe('running');
  const { ipc, chatMarkRead, send } = harness();
  await expect(ipc.cancelInboxMarkAllRead(e, { jobId: chatJob.id })).rejects.toThrow(/^inbox-read-job-missing$/);
  await expect(ipc.cancelInboxMarkAllRead(e, { jobId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' })).rejects.toThrow(
    /^inbox-read-job-missing$/,
  );
  expect(chatMarkRead).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(db.prepare('SELECT state FROM chat_mark_read_jobs WHERE id=?').pluck().get(chatJob.id)).toBe('running');
});

it('a job the worker refuses before acceptance rejects with its code; cancel reports through the Inbox event', async () => {
  chat('m1');
  const refused = harness({ backfill: () => ({ chatMarkRead: () => Promise.reject(new Error('worker-gone')) }) });
  await expect(refused.ipc.startInboxMarkAllRead(e, { choice: { kind: 'all' } })).rejects.toThrow(/^worker-gone$/);
  const { ipc, send, chatMarkRead } = harness();
  const job = await ipc.startInboxMarkAllRead(e, { choice: { kind: 'all' } });
  await vi.waitFor(() => expect(readIds()).toHaveLength(1));
  const cancelled = await ipc.cancelInboxMarkAllRead(e, { jobId: job.id });
  expect(chatMarkRead).toHaveBeenLastCalledWith({ action: 'cancel', jobId: job.id }, expect.any(Function));
  expect(cancelled.id).toBe(job.id);
  expect(send).toHaveBeenLastCalledWith(
    'onInboxLocalChanged',
    expect.objectContaining({ kind: 'inbox-mark-all-read', readJob: expect.objectContaining({ id: job.id }) }),
  );
});
