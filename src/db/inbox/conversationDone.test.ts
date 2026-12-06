/** Done marks (prioritized-attention-by-turn D6): one local mark per account-scoped conversation, set and restored. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { inboxConversationOfRecord } from './inboxConversations';
import { setConversationAttention } from './attentionConversationRules';
import { recordAttention } from './inboxAttention';
import { setDefaultLevels } from '../contacts/contactGroups';
import { beginSourceDisconnect, finishSourceAccountDeletion, removeSourceRecords } from '../source/sourceRetention';
import {
  conversationAnsweredSql,
  conversationDoneSql,
  conversationDoneThrough,
  markConversationAnswered,
  setConversationDone,
  undoConversationDone,
} from './conversationDone';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

const gmail = (key: string, thread: string, accountKey?: string) =>
  seedRecord(db, 'gmail', key, {
    ...(accountKey ? { accountKey } : {}),
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = thread;
    },
  });
const marks = () =>
  db
    .prepare(
      'SELECT source,account_key,identity_kind,native_conversation_id,done_through,updated_at FROM inbox_conversation_done',
    )
    .all();
const revision = (accountId: string): number =>
  (
    db
      .prepare('SELECT coalesce(max(revision),0) r FROM inbox_attention_accounts WHERE account_id=?')
      .get(accountId) as {
      r: number;
    }
  ).r;
const doneOf = (recordId: string): number | null =>
  (
    db.prepare(`SELECT ${conversationDoneSql('gmail')} d FROM gmail_messages m WHERE m.record_id=?`).get(recordId) as {
      d: number | null;
    }
  ).d;
const answers = () =>
  db
    .prepare(
      'SELECT source,account_key,identity_kind,native_conversation_id,answered_through,updated_at FROM inbox_conversation_answered',
    )
    .all();
const answeredOf = (recordId: string): number | null =>
  (
    db
      .prepare(`SELECT ${conversationAnsweredSql('gmail')} a FROM gmail_messages m WHERE m.record_id=?`)
      .get(recordId) as { a: number | null }
  ).a;
const doneRow = () =>
  db
    .prepare('SELECT done_through,updated_at,previous_done_through,previous_updated_at FROM inbox_conversation_done')
    .all();

it('sets, replaces, clears and restores a mark, returning the value each call replaced', () => {
  const record = gmail('one', 't-1');
  const ref = inboxConversationOfRecord(db, record.id)!;
  expect(conversationDoneThrough(db, ref)).toBeNull();
  expect(setConversationDone(db, ref, 100, 1)).toBeNull();
  expect(conversationDoneThrough(db, ref)).toBe(100);
  expect(setConversationDone(db, ref, 200, 2)).toBe(100);
  expect(conversationDoneThrough(db, ref)).toBe(200);
  // Undo sends back the value its Done replaced.
  expect(setConversationDone(db, ref, 100, 3)).toBe(200);
  expect(conversationDoneThrough(db, ref)).toBe(100);
  // null deletes the mark and returns what was stored; sending that back restores it.
  expect(setConversationDone(db, ref, null, 4)).toBe(100);
  expect(conversationDoneThrough(db, ref)).toBeNull();
  expect(marks()).toEqual([]);
  expect(setConversationDone(db, ref, 100, 5)).toBeNull();
  expect(marks()).toEqual([
    {
      source: 'gmail',
      account_key: expect.any(String),
      identity_kind: 'native',
      native_conversation_id: 't-1',
      done_through: 100,
      updated_at: 5,
    },
  ]);
});

it('changes nothing when the same mark is set twice', () => {
  const record = gmail('one', 't-1');
  const ref = inboxConversationOfRecord(db, record.id)!;
  expect(setConversationDone(db, ref, 100, 1)).toBeNull();
  const before = { marks: marks(), revision: revision(ref.accountId) };
  expect(setConversationDone(db, ref, 100, 2)).toBe(100);
  expect({ marks: marks(), revision: revision(ref.accountId) }).toEqual(before);
  // Clearing an absent mark changes nothing either.
  expect(setConversationDone(db, ref, null, 3)).toBe(100);
  const cleared = revision(ref.accountId);
  expect(setConversationDone(db, ref, null, 4)).toBeNull();
  expect(revision(ref.accountId)).toBe(cleared);
});

it('stores a conversation with no native value under its record identity', () => {
  const record = gmail('lone', '');
  const ref = inboxConversationOfRecord(db, record.id)!;
  expect(ref.identity).toEqual({ kind: 'record', id: record.id });
  setConversationDone(db, ref, 50, 1);
  expect(marks()).toMatchObject([{ identity_kind: 'record', native_conversation_id: record.id, done_through: 50 }]);
  expect(conversationDoneThrough(db, ref)).toBe(50);
  expect(doneOf(record.id)).toBe(50);
});

it('refuses a conversation with no held live row and an invalid value', () => {
  const record = gmail('one', 't-1');
  const ref = inboxConversationOfRecord(db, record.id)!;
  expect(() => setConversationDone(db, { ...ref, identity: { kind: 'native', id: 'missing' } }, 100, 1)).toThrow(
    'attention-conversation-missing',
  );
  expect(() => setConversationDone(db, { ...ref, identity: { kind: 'record', id: record.id } }, 100, 1)).toThrow(
    'attention-conversation-missing',
  );
  // A through value that is not a safe integer is refused before any read.
  expect(() => setConversationDone(db, ref, 1.5, 1)).toThrow('invalid-conversation-done');
  expect(() => setConversationDone(db, ref, Number.NaN, 1)).toThrow('invalid-conversation-done');
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
  expect(() => setConversationDone(db, ref, 100, 1)).toThrow('attention-conversation-missing');
  expect(marks()).toEqual([]);
});

// Value: protects=a mail reply confirmed in Brief clears its conversation before the next source check (spec "A mail
// reply sent in Brief", D7); fails_when=the mark misses the conversation, lowers a later mark, or writes for a parent
// Brief does not hold; seam=markConversationAnswered.
it('marks the parent conversation answered through its newest held message', () => {
  const at = (key: string, thread: string, timestamp: number, accountKey?: string) =>
    seedRecord(db, 'gmail', key, {
      ...(accountKey ? { accountKey } : {}),
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.threadId = thread;
        p.timestamp = timestamp;
      },
    });
  const parent = at('parent', 't-1', 100);
  const newest = at('newest', 't-1', 300);
  at('other-thread', 't-2', 900);
  at('other-account', 't-1', 800, 'other');
  const ref = inboxConversationOfRecord(db, parent.id)!;
  markConversationAnswered(db, parent.id, 1);
  expect(answers()).toEqual([
    {
      source: 'gmail',
      account_key: expect.any(String),
      identity_kind: 'native',
      native_conversation_id: 't-1',
      answered_through: 300,
      updated_at: 1,
    },
  ]);
  expect(answeredOf(newest.id)).toBe(300);
  // A reply is not Done.
  expect(conversationDoneThrough(db, ref)).toBeNull();
  expect(marks()).toEqual([]);
  // A later reply mark is never lowered.
  expect(markConversationAnswered(db, parent.id, 2, { sentAt: 200 })).toBeNull();
  expect(answeredOf(newest.id)).toBe(300);
  // A threadless parent is its own conversation.
  const lone = at('lone', '', 50);
  markConversationAnswered(db, lone.id, 4);
  expect(answeredOf(lone.id)).toBe(50);
  expect(answers()).toMatchObject([
    { identity_kind: 'native', native_conversation_id: 't-1', answered_through: 300 },
    { identity_kind: 'record', native_conversation_id: lone.id, answered_through: 50 },
  ]);
  // A parent Brief does not hold writes nothing.
  const before = answers();
  markConversationAnswered(db, 'gmail:missing', 5);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(newest.id);
  const gone = at('gone', 't-3', 10);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone.id);
  markConversationAnswered(db, gone.id, 6);
  expect(answers()).toEqual(before);
  expect(marks()).toEqual([]);
});

// Value: protects=a reply sent in Brief does not act as Done (add-inbox-priorities D6), so the Done row keeps the time
// of the user's Done choice; fails_when=a reply writes, raises or touches the Done row; seam=markConversationAnswered.
it('leaves the Done row and its updated_at unchanged when a reply is confirmed', () => {
  const at = (key: string, timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.threadId = 't-done';
        p.timestamp = timestamp;
      },
    });
  const parent = at('parent', 100);
  at('newest', 300);
  const ref = inboxConversationOfRecord(db, parent.id)!;
  setConversationDone(db, ref, 100, 7);
  const before = { done: doneRow(), revision: revision(ref.accountId) };
  expect(before.done).toEqual([
    { done_through: 100, updated_at: 7, previous_done_through: null, previous_updated_at: null },
  ]);
  expect(markConversationAnswered(db, parent.id, 9, { sentAt: 1_000, accountId: ref.accountId })).toBe(ref.accountId);
  expect(doneRow()).toEqual(before.done);
  expect(answers()).toMatchObject([{ answered_through: 300, updated_at: 9 }]);
  // The answered write still moves the account's attention generation.
  expect(revision(ref.accountId)).toBeGreaterThan(before.revision);
});

// Value: protects=one Done can be taken back from the done list while an earlier Done stays with its own time (specs
// "Done twice, undone once" and "Show and undo", D8: counts read updated_at against reset_at); fails_when=Done forgets
// the mark or the time it replaced, Undo stamps the restored mark with the Undo time, or Undo removes the earlier mark;
// seam=undoConversationDone.
it('takes back one Done at a time with its own time, then removes the row', () => {
  const record = gmail('one', 't-1');
  const ref = inboxConversationOfRecord(db, record.id)!;
  expect(undoConversationDone(db, ref, 1)).toBeNull();
  // Done at mark time t1=100, written at clock c1=2.
  expect(setConversationDone(db, ref, 100, 2)).toBeNull();
  expect(doneRow()).toEqual([
    { done_through: 100, updated_at: 2, previous_done_through: null, previous_updated_at: null },
  ]);
  // Done again at t2=200, written at c2=3.
  expect(setConversationDone(db, ref, 200, 3)).toBe(100);
  expect(doneRow()).toEqual([{ done_through: 200, updated_at: 3, previous_done_through: 100, previous_updated_at: 2 }]);
  // The same value again writes nothing, so the replaced mark and time stay.
  expect(setConversationDone(db, ref, 200, 4)).toBe(200);
  expect(doneRow()).toEqual([{ done_through: 200, updated_at: 3, previous_done_through: 100, previous_updated_at: 2 }]);
  const revisionBefore = revision(ref.accountId);
  // Undo at c3=5 restores t1 with c1, not c3.
  expect(undoConversationDone(db, ref, 5)).toBe(100);
  expect(doneRow()).toEqual([
    { done_through: 100, updated_at: 2, previous_done_through: null, previous_updated_at: null },
  ]);
  expect(conversationDoneThrough(db, ref)).toBe(100);
  expect(revision(ref.accountId)).toBeGreaterThan(revisionBefore);
  expect(undoConversationDone(db, ref, 6)).toBeNull();
  expect(marks()).toEqual([]);
  expect(conversationDoneThrough(db, ref)).toBeNull();
  // Nothing to take back writes nothing.
  const cleared = revision(ref.accountId);
  expect(undoConversationDone(db, ref, 7)).toBeNull();
  expect(revision(ref.accountId)).toBe(cleared);
  // Clearing with null removes the row and its replaced value.
  setConversationDone(db, ref, 100, 8);
  setConversationDone(db, ref, 200, 9);
  setConversationDone(db, ref, null, 10);
  expect(marks()).toEqual([]);
  expect(undoConversationDone(db, ref, 11)).toBeNull();
});

it('refuses an Undo for a conversation with no held live row and an invalid time', () => {
  const record = gmail('one', 't-1');
  const ref = inboxConversationOfRecord(db, record.id)!;
  setConversationDone(db, ref, 100, 1);
  expect(() => undoConversationDone(db, ref, -1)).toThrow('invalid-attention-time');
  expect(() => undoConversationDone(db, { ...ref, identity: { kind: 'native', id: 'missing' } }, 2)).toThrow(
    'attention-conversation-missing',
  );
  expect(marks()).toMatchObject([{ done_through: 100 }]);
});

// Value: protects=a late confirmation (Check again hours later) never covers a message that arrived after the reply
// was sent, and a parent in another account is never marked (fix round 1, I2 and M2); fails_when=the mark is the
// newest held time at confirmation, or the account is not checked; seam=markConversationAnswered.
it('marks no later than the dispatch time, and only for the attempt account', () => {
  setDefaultLevels(db, { unknown: 'usual' }, 0);
  const at = (key: string, timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.threadId = 't-late';
        p.timestamp = timestamp;
      },
    });
  const parent = at('parent', 100);
  // Held after the reply was dispatched at 200, before the confirmation.
  const later = at('later', 300);
  const ref = inboxConversationOfRecord(db, parent.id)!;
  setConversationAttention(db, ref, 'always', 1);
  // Another account refuses the mark.
  expect(markConversationAnswered(db, parent.id, 2, { sentAt: 200, accountId: 'another-account' })).toBeNull();
  expect(answers()).toEqual([]);
  expect(markConversationAnswered(db, parent.id, 3, { sentAt: 200, accountId: ref.accountId })).toBe(ref.accountId);
  expect(answeredOf(parent.id)).toBe(200);
  // The reply answers the parent (its reason says the user replied); it is not Done.
  expect(recordAttention(db, 'gmail', parent.id)).toMatchObject({ bucket: 'caught-up', deciding: { kind: 'replied' } });
  expect(recordAttention(db, 'gmail', later.id)?.bucket).toBe('attention');
  // A dispatch after the newest held message marks through the newest held message.
  markConversationAnswered(db, parent.id, 4, { sentAt: 1_000, accountId: ref.accountId });
  expect(answeredOf(parent.id)).toBe(300);
  expect(recordAttention(db, 'gmail', later.id)?.bucket).toBe('caught-up');
  expect(marks()).toEqual([]);
});

it('reads a mark per row only for its own account and conversation', () => {
  const first = gmail('one', 't-1');
  const sibling = gmail('two', 't-1');
  const otherThread = gmail('three', 't-2');
  const otherAccount = gmail('four', 't-1', 'other');
  setConversationDone(db, inboxConversationOfRecord(db, first.id)!, 100, 1);
  expect(doneOf(first.id)).toBe(100);
  expect(doneOf(sibling.id)).toBe(100);
  expect(doneOf(otherThread.id)).toBeNull();
  // The same thread id in another account is another conversation.
  expect(doneOf(otherAccount.id)).toBeNull();
});

it('keeps a mark when its account is disconnected', () => {
  const record = gmail('one', 't-1');
  const ref = inboxConversationOfRecord(db, record.id)!;
  setConversationDone(db, ref, 100, 1);
  beginSourceDisconnect(db, 'gmail', 'keep', ref.accountId);
  expect(marks()).toMatchObject([{ native_conversation_id: 't-1', done_through: 100 }]);
  beginSourceDisconnect(db, 'gmail', 'delete', ref.accountId);
  removeSourceRecords(db, 'gmail', ref.accountId);
  finishSourceAccountDeletion(db, 'gmail', ref.accountId);
  expect(marks()).toMatchObject([{ native_conversation_id: 't-1', done_through: 100 }]);
});
